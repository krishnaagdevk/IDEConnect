import { nodeFetch } from "./net/nodeFetch.js";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { Logger } from "./logger.js";
import type { McpHttpServerHandle, McpSessionSummary } from "./mcp/server.js";
import { detectUrlChange, restartProviderOrder } from "./tunnel/urlChange.js";
import { probeMcpEndpoint } from "./mcp/selfTest.js";
import type { ActivityBus } from "./audit/activityBus.js";
import { PermissionManager } from "./security/permissionManager.js";
import { resolveNgrokStaticDomain, staticDomainSource } from "./ngrok/config.js";
import { ngrokAuthtokenSource, resolveNgrokAuthtokenSecure } from "./ngrok/secrets.js";
import type { NgrokTunnelHandle } from "./ngrok/tunnel.js";
import type { PublicTunnelHandle, PublicTunnelProvider } from "./tunnel/types.js";
import { workspaceFolderName } from "./workspace/filesystem.js";
import { revertEditBatch } from "./workspace/undoExecutor.js";
import { StatusBarController } from "./ui/statusBar.js";
import { shouldShowAutonomyNotice, turboOffLevel } from "./ui/turboIndicator.js";
import {
  ConnectorPanel,
  type ConnectorPanelState,
  type PanelViewStep,
} from "./ui/connectorPanel.js";
import type { AppServices } from "./core/appServices.js";
import type { ToolPermissionStore } from "./security/toolPermissions.js";
import { appendTokenToMcpUrl } from "./auth/authenticationManager.js";
import { profileUrl } from "./ui/wizard/wizardLogic.js";
import { explicitToolProfile, type ToolProfile } from "./mcp/toolDefinitions.js";
import {
  buildAiSetupPrompt,
  buildClientMcpConfig,
  buildGeminiMdTemplate,
  CLIENT_CONFIG_META,
  type McpClientConfigTarget,
} from "./mcp/clientConfigs.js";
import { buildKimiPluginArchive } from "./mcp/kimiPlugin.js";
import { buildHandoffPrompt } from "./context/handoffPrompt.js";
import type { ProjectContext } from "./context/projectContext.js";
import { buildProjectSlug } from "./hub/projectSlug.js";
import { getOrCreateHubSecret, hashAuthToken } from "./hub/registry.js";
import {
  ensureHubRunning,
  notifyHubWindowFocus,
  registerWindowWithHub,
  sendHubHeartbeat,
  setHubProjectExposure,
  syncHubAuth,
  unregisterWindowFromHub,
  type HubConnectionInfo,
} from "./hub/hubClient.js";

const AUTONOMY_BEFORE_TURBO_KEY = "ideconnect.autonomyBeforeTurbo";
const AUTONOMY_NOTICE_KEY = "ideconnect.autonomyNoticeHandled";

const SETUP_DOCS_URL =
  "https://ngrok.com/docs/guides/other-guides/using-ngrok-with-vs-code/#install-ngrok";

export const CONTINUE_CHAT_TARGETS: ReadonlyArray<{ label: string; url: string }> = [
  { label: "Claude", url: "https://claude.ai/new" },
  { label: "ChatGPT", url: "https://chatgpt.com/" },
  { label: "Gemini", url: "https://gemini.google.com/app" },
  { label: "Grok", url: "https://grok.com/" },
  { label: "Kimi", url: "https://www.kimi.com/" },
];

export type ConnectionMode = "public" | "local";

export class ConnectionService {
  private readonly log: Logger;
  private readonly statusBar: StatusBarController;
  private readonly panel: ConnectorPanel;
  private readonly context: vscode.ExtensionContext;
  private readonly services: AppServices;

  private mcp: McpHttpServerHandle | undefined;
  private tunnel: PublicTunnelHandle | undefined;
  private connectorUrl: string | undefined;
  private localConnectorUrl: string | undefined;
  private connectionMode: ConnectionMode | undefined;
  private publicProvider: PublicTunnelProvider | undefined;
  private lastError: string | undefined;
  private lastWarning: string | undefined;
  private starting = false;
  private startPromise: Promise<void> | undefined;
  private healthLoopTimer: ReturnType<typeof setInterval> | undefined;
  private lastHealthTickAt = 0;
  private consecutiveTunnelFailures = 0;
  private reconnectingTunnel = false;
  private hub: HubConnectionInfo | undefined;
  private projectSlug: string | undefined;
  private hasProjectToken = false;
  private focusSub: vscode.Disposable | undefined;
  private hubHeartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private cachedGitSummary:
    { value: { branch?: string; dirty?: boolean }; expiresAt: number } | undefined;
  private windowFocusDisposable: vscode.Disposable | undefined;
  private lockedProjectUrl: string | undefined;
  private hubExposed = true;

  get isRunning(): boolean {
    return Boolean(this.mcp);
  }

  constructor(
    context: vscode.ExtensionContext,
    services: AppServices,
    statusBar: StatusBarController,
    panel: ConnectorPanel,
  ) {
    this.context = context;
    this.services = services;
    this.log = new Logger("IDEConnect");
    this.statusBar = statusBar;
    this.panel = panel;
    context.subscriptions.push(this.log);
    this.refreshTurboIndicator();
  }

  getPublicConnectorUrl(): string | undefined {
    return this.connectorUrl;
  }

  getLocalConnectorUrl(): string | undefined {
    return this.localConnectorUrl;
  }

  getToolPermissionStore(): ToolPermissionStore {
    return this.services.toolPermissions;
  }

  getEditHistoryStore() {
    return this.services.editHistory;
  }

  getActivityBus(): ActivityBus {
    return this.services.activity;
  }

  getConnectedSessions(): McpSessionSummary[] {
    return this.mcp?.listSessions() ?? [];
  }

  /** Pause/Resume one chat from the sidebar. Unknown ids are ignored. */
  setChatPaused(chatId: string, on: boolean): void {
    const chat = this.services.activeClients.list().find((c) => c.chatId === chatId);
    if (!chat) {
      return;
    }
    this.services.activeClients.setPaused(chatId, on);
    if (!on) {
      PermissionManager.resumeClient(chat.clientName);
    }
    this.auditChat(on ? "chat.pause" : "chat.resume", chat.clientName);
  }

  /** Pause, deny the chat's waiting approvals and kill the processes it owns. Files stay. */
  async stopChat(chatId: string): Promise<void> {
    const chat = this.services.activeClients.list().find((c) => c.chatId === chatId);
    if (!chat) {
      return;
    }
    this.services.activeClients.setPaused(chatId, true);
    for (const p of PermissionManager.listPendingApprovals()) {
      if (p.client === chat.clientName) {
        PermissionManager.resolvePendingApproval(p.id, "deny");
      }
    }
    const ended = (await this.services.processes?.stopOwned(chatId)) ?? 0;
    this.auditChat("chat.stop", chat.clientName);
    void vscode.window.showInformationMessage(
      `IDEConnect: stopped ${chat.clientName}. ${ended} running process${ended === 1 ? "" : "es"} ended.`,
    );
  }

  private auditChat(operation: string, client: string): void {
    void this.services.audit
      .record({ operation, client, result: "ALLOWED", decision: "user-allow" })
      .catch(() => undefined);
  }

  getPanelState(): ConnectorPanelState {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const workspaceName =
      folders.length === 0
        ? "(no workspace)"
        : folders.map((f) => workspaceFolderName(f.uri.fsPath)).join(", ");
    return {
      workspaceName,
      mcpRunning: Boolean(this.mcp),
      starting: this.starting,
      publicUrl: this.connectorUrl,
      lockedProjectUrl: this.lockedProjectUrl,
      localPort: this.mcp?.port,
      connectionMode: this.connectionMode,
      publicProvider: this.publicProvider,
      projectSlug: this.projectSlug,
      projectExposed: this.hubExposed,
      hasProjectToken: this.hasProjectToken,
      hubEnabled: vscode.workspace.getConfiguration("ideconnect").get<boolean>("hub.enabled", true),
      routeRootToFocusedWindow: vscode.workspace
        .getConfiguration("ideconnect")
        .get<boolean>("hub.routeRootToFocusedWindow", false),
      turboMode: this.isTurboMode(),
      lastEditedFile: this.services.editHistory.peekLatest()?.path,
      undoableEditCount: this.services.editHistory.size,
      lastRedoableFile: this.services.editHistory.peekLatestRedo()?.path,
      redoableEditCount: this.services.editHistory.redoSize,
      warning: this.lastWarning,
      error: this.lastError,
      urlChanged: this.urlChanged,
    };
  }

  async undoLastEdit(): Promise<void> {
    const batch = this.services.editHistory.popLatestBatch();
    if (batch.length === 0) {
      vscode.window.showInformationMessage("No recent AI edits to undo.");
      return;
    }

    try {
      const { summaries, inverseSnapshots } = await revertEditBatch(this.services.security, batch);
      if (inverseSnapshots.length > 0) {
        this.services.editHistory.pushRedoBatch([...inverseSnapshots].reverse());
      }
      vscode.window.showInformationMessage(
        summaries.length === 1
          ? summaries[0]
          : `Reverted ${summaries.length} changes:\n${summaries.join("\n")}`,
      );
      this.panel.update();
    } catch (err: unknown) {
      this.services.editHistory.restoreUndoBatch([...batch].reverse());
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Undo failed: ${message}`);
    }
  }

  async redoLastEdit(): Promise<void> {
    const batch = this.services.editHistory.popLatestRedoBatch();
    if (batch.length === 0) {
      vscode.window.showInformationMessage("No undone AI edits to redo.");
      return;
    }

    try {
      const { summaries, inverseSnapshots } = await revertEditBatch(this.services.security, batch);
      if (inverseSnapshots.length > 0) {
        this.services.editHistory.restoreUndoBatch([...inverseSnapshots].reverse());
      }
      vscode.window.showInformationMessage(
        summaries.length === 1
          ? `Redid: ${summaries[0]}`
          : `Redid ${summaries.length} changes:\n${summaries.join("\n")}`,
      );
      this.panel.update();
    } catch (err: unknown) {
      this.services.editHistory.pushRedoBatch([...batch].reverse());
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Redo failed: ${message}`);
    }
  }

  /**
   * Turbo Mode = "never prompt". It is a view over `ideconnect.autonomy` (the single source of
   * truth, `workspace-auto` by default), plus the legacy `turboMode` flag.
   */
  isTurboMode(): boolean {
    const cfg = vscode.workspace.getConfiguration("ideconnect");
    const autonomy = cfg.get<string>("autonomy", "ask");
    return (
      autonomy === "full" || autonomy === "unrestricted" || cfg.get<boolean>("turboMode", false)
    );
  }

  private turboOffAt: number | undefined;
  private turboTimer: ReturnType<typeof setInterval> | undefined;

  /** Syncs the status bar with Turbo state and runs the optional auto-off timer. */
  refreshTurboIndicator(): void {
    const on = this.isTurboMode();
    if (!on) {
      this.turboOffAt = undefined;
    }
    if (on && this.turboOffAt === undefined) {
      const minutes = vscode.workspace
        .getConfiguration("ideconnect")
        .get<number>("turbo.autoOffMinutes", 0);
      if (Number.isFinite(minutes) && minutes > 0) {
        this.turboOffAt = Date.now() + minutes * 60_000;
      }
    }
    if (this.turboOffAt !== undefined && !this.turboTimer) {
      this.turboTimer = setInterval(() => {
        if (this.turboOffAt !== undefined && Date.now() >= this.turboOffAt) {
          this.turboOffAt = undefined;
          void this.toggleTurboMode();
          return;
        }
        this.refreshTurboIndicator();
      }, 30_000);
      this.turboTimer.unref?.();
    }
    if (this.turboOffAt === undefined && this.turboTimer) {
      clearInterval(this.turboTimer);
      this.turboTimer = undefined;
    }
    this.statusBar.setTurbo(on, this.turboOffAt ? this.turboOffAt - Date.now() : undefined);
  }

  async toggleTurboMode(): Promise<boolean> {
    const next = !this.isTurboMode();
    const cfg = vscode.workspace.getConfiguration("ideconnect");
    try {
      if (next) {
        await this.context.globalState.update(
          AUTONOMY_BEFORE_TURBO_KEY,
          cfg.get<string>("autonomy", "ask"),
        );
      }
      await cfg.update(
        "autonomy",
        next
          ? "unrestricted"
          : turboOffLevel(this.context.globalState.get<string>(AUTONOMY_BEFORE_TURBO_KEY)),
        vscode.ConfigurationTarget.Global,
      );
      if (cfg.get<boolean>("turboMode", false)) {
        await cfg.update("turboMode", false, vscode.ConfigurationTarget.Global);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.error(`Failed to change Turbo Mode: ${message}`);
      vscode.window.showErrorMessage(`IDEConnect: could not change Turbo Mode (${message}).`);
      return this.isTurboMode();
    }
    void this.services.audit
      .record({
        operation: "settings.turboMode",
        result: "ALLOWED",
        decision: "user-allow",
        detail: next ? "Turbo Mode enabled" : "Turbo Mode disabled",
      })
      .catch(() => undefined);
    this.log.info(`Turbo Mode ${next ? "ENABLED" : "DISABLED"}`);
    this.refreshTurboIndicator();
    this.panel.update();
    vscode.window.showInformationMessage(
      next
        ? "IDEConnect Turbo Mode ON: agents run without approval prompts."
        : "IDEConnect Turbo Mode OFF: approval prompts restored.",
    );
    return next;
  }

  /**
   * Once, for users who finished setup while the default was "no prompts": tell them commands and
   * deletes now ask first. The flag is set up front (also on fresh installs) so it never repeats.
   */
  async maybeShowAutonomyNotice(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("ideconnect");
    const gs = this.context.globalState;
    const show = shouldShowAutonomyNotice({
      explicitlySet: cfg.inspect("autonomy")?.globalValue !== undefined,
      legacyTurbo: cfg.get<boolean>("turboMode", false),
      completedSetup: gs.get<boolean>("ideconnect.hasCompletedSetup", false),
      alreadyHandled: gs.get<boolean>(AUTONOMY_NOTICE_KEY, false),
    });
    if (gs.get<boolean>(AUTONOMY_NOTICE_KEY, false) !== true) {
      await gs.update(AUTONOMY_NOTICE_KEY, true);
    }
    if (!show) {
      return;
    }
    const timeoutMs = cfg.get<number>("approvalTimeoutMs", 45_000);
    const secs = Math.round(timeoutMs / 1000);
    const choice = await vscode.window.showInformationMessage(
      "IDEConnect now asks before AI chats run commands or delete files. File edits still apply automatically." +
        (secs > 0 ? ` A prompt you don't answer in ${secs} seconds is refused.` : ""),
      "Keep no prompts (Turbo)",
      "OK",
    );
    if (choice === "Keep no prompts (Turbo)" && !this.isTurboMode()) {
      await this.toggleTurboMode();
    }
  }

  showConnectorPanel(step?: PanelViewStep): void {
    this.panel.show(this.context, this, step);
  }

  async openLocalConnector(): Promise<void> {
    const url = this.localConnectorUrl ?? this.connectorUrl;
    if (!url) {
      vscode.window.showWarningMessage("IDEConnect is not running. Start IDEConnect first.");
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  async start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    const run = this.runStart().finally(() => {
      this.startPromise = undefined;
    });
    this.startPromise = run;
    return run;
  }

  private async runStart(): Promise<void> {
    if (this.starting) {
      return;
    }

    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      this.lastError = "IDEConnect requires an opened folder/workspace.";
      vscode.window.showErrorMessage(this.lastError);
      this.statusBar.setStatus("error", this.lastError);
      return;
    }

    this.starting = true;
    this.lastError = undefined;
    this.lastWarning = undefined;
    this.statusBar.setStatus("connecting");
    this.panel.update();
    this.log.show(true);

    try {
      await this.stopInternal();
      this.services.refreshConfig();
      await this.services.auth.ensureToken();
      await this.services.bindWorkspace(folders);

      const config = vscode.workspace.getConfiguration("ideconnect");
      const publicEnabled = config.get<boolean>("ngrok.enabled", true);
      const publicProvider = config.get<PublicTunnelProvider>("public.provider", "ngrok");
      const authtoken = await resolveNgrokAuthtokenSecure(
        this.context,
        config.get<string>("ngrok.authtoken", ""),
      );

      this.log.info("IDEConnect starting…");
      if (publicEnabled) {
        this.log.info(`Public HTTPS tunnel: ${publicProvider}`);
      }
      if (publicProvider === "ngrok" && authtoken) {
        this.log.info(
          `ngrok authtoken: configured (${ngrokAuthtokenSource(this.context, config)})`,
        );
      } else if (publicProvider === "ngrok") {
        this.log.info("ngrok authtoken: not set");
      }

      const configuredPort = config.get<number>("mcp.port", 0);
      const hubEnabled = config.get<boolean>("hub.enabled", true);
      const hubPort = config.get<number>("hub.port", 39393);
      const routeRootToFocusedWindow = config.get<boolean>("hub.routeRootToFocusedWindow", false);
      const allowEphemeralFallback = config.get<boolean>("ngrok.allowEphemeralFallback", false);
      let hubFailure: string | undefined;
      const slugOverride = config.get<string>("hub.projectSlug", "");
      const primaryFolder = folders[0]!;
      this.projectSlug = buildProjectSlug(
        primaryFolder.uri.fsPath,
        primaryFolder.name,
        slugOverride,
      );
      const hubSecret = hubEnabled ? await getOrCreateHubSecret() : undefined;

      const savedPort = this.context.globalState.get<number>(
        `ideconnect.lastPort.${this.projectSlug}`,
        0,
      );
      const preferredPort = configuredPort > 0 ? configuredPort : savedPort;
      const configuredSessionMode = config.get<"stateless" | "stateful">(
        "mcp.sessionMode",
        "stateless",
      );
      const sessionMode =
        hubEnabled && configuredSessionMode === "stateful" ? "stateless" : configuredSessionMode;
      if (hubEnabled && configuredSessionMode === "stateful") {
        this.log.warn(
          "Stateless mode is required when IDEConnect Hub is active; using stateless mode.",
        );
      }
      this.hubExposed = this.context.globalState.get<boolean>(
        `ideconnect.exposed.${this.projectSlug}`,
        true,
      );
      const projectIdentity = { slug: this.projectSlug, name: primaryFolder.name };

      const requireAuth = config.get<boolean>("mcp.requireAuth", true);
      const toolProfile = explicitToolProfile(config);
      if (publicEnabled && !requireAuth) {
        const msg =
          "Refusing to start a public tunnel with MCP authentication disabled. Enable ideconnect.mcp.requireAuth first.";
        this.lastError = msg;
        this.log.error(msg);
        this.statusBar.setStatus("error", msg);
        this.panel.update();
        void vscode.window.showErrorMessage(`IDEConnect: ${msg}`);
        return;
      }

      const { startMcpHttpServer } = await import("./mcp/server.js");
      try {
        this.mcp = await startMcpHttpServer({
          services: this.services,
          log: this.log,
          preferredPort,
          auth: this.services.auth,
          requireAuth,
          version: String(this.context.extension.packageJSON?.version ?? ""),
          toolProfile,
          sessionMode,
          hubSecret,
          projectIdentity,
          onAuthChanged: () => this.syncAuthToHub(),
          onPrimaryTokenInUrl: () => this.warnPrimaryTokenInUrl(),
        });
      } catch (err) {
        if (preferredPort > 0 && configuredPort === 0) {
          this.log.warn(`Saved port ${preferredPort} busy, falling back to ephemeral port.`);
          this.mcp = await startMcpHttpServer({
            services: this.services,
            log: this.log,
            preferredPort: 0,
            auth: this.services.auth,
            requireAuth,
            version: String(this.context.extension.packageJSON?.version ?? ""),
            toolProfile,
            sessionMode,
            hubSecret,
            projectIdentity,
            onAuthChanged: () => this.syncAuthToHub(),
            onPrimaryTokenInUrl: () => this.warnPrimaryTokenInUrl(),
          });
        } else {
          throw err;
        }
      }
      if (configuredPort === 0) {
        void this.context.globalState.update(
          `ideconnect.lastPort.${this.projectSlug}`,
          this.mcp.port,
        );
      }
      this.localConnectorUrl = `http://127.0.0.1:${this.mcp.port}/mcp`;
      if (publicEnabled) {
        this.connectionMode = "public";
        this.publicProvider = publicProvider;
      } else {
        this.connectorUrl = this.localConnectorUrl;
        this.connectionMode = "local";
        this.publicProvider = undefined;
        this.panel.update();
      }
      this.log.info(`Local MCP connector: ${this.localConnectorUrl}`);

      let usedPublicTunnel = false;
      if (hubEnabled) {
        const staticDomain = resolveNgrokStaticDomain(config.get<string>("ngrok.domain", ""));
        const sharedToken = await this.services.auth.getToken();
        const projectToken = await this.services.auth.getProjectToken(this.projectSlug);
        this.hasProjectToken = Boolean(projectToken);
        const namedValues = await this.services.auth.listNamedTokenValues();

        try {
          this.log.info("Starting IDEConnect Hub and public tunnel…");
          const hubInfo = await ensureHubRunning({
            extensionPath: this.context.extensionPath,
            port: hubPort,
            requireAuth,
            sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
            namedTokenHashes: namedValues.map(hashAuthToken),
            routeRootToFocusedWindow,
            publicEnabled,
            publicProvider,
            ngrokAuthtoken: authtoken,
            ngrokStaticDomain: staticDomain,
            ngrokAllowEphemeralFallback: allowEphemeralFallback,
            cloudflaredPath: config.get<string>("cloudflared.path", ""),
          });
          this.hub = hubInfo;
          this.log.info("Hub ready; registering this window…");
          // Branch/dirty are cosmetic and the heartbeat re-sends them, so a slow git must not block.
          const gitInfo = await Promise.race([
            this.readGitSummary(),
            new Promise<{ branch?: string; dirty?: boolean }>((r) =>
              setTimeout(() => r({}), 1_000),
            ),
          ]);
          const regResult = await registerWindowWithHub(hubInfo, {
            slug: this.projectSlug,
            name: primaryFolder.name,
            folder: primaryFolder.name,
            branch: gitInfo.branch,
            dirty: gitInfo.dirty,
            exposed: this.hubExposed,
            port: this.mcp.port,
            pid: process.pid,
            tokenHash: projectToken ? hashAuthToken(projectToken) : undefined,
            sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
            namedTokenHashes: namedValues.map(hashAuthToken),
          });
          const hubPublicUrl = regResult.publicUrl ?? hubInfo.publicUrl;
          this.localConnectorUrl = `${regResult.localBaseUrl}/mcp`;
          this.lockedProjectUrl = `${hubPublicUrl ?? regResult.localBaseUrl}/p/${this.projectSlug}/mcp`;
          if (hubPublicUrl) {
            this.connectorUrl = `${hubPublicUrl}/mcp`;
            this.connectionMode = "public";
            this.publicProvider = publicProvider;
            usedPublicTunnel = true;
            this.log.info(
              `Hub single connector URL: ${this.connectorUrl} (project: ${this.projectSlug})`,
            );
          } else {
            this.log.info(
              `Hub local connector URL: ${this.localConnectorUrl} (project: ${this.projectSlug})`,
            );
          }
          this.startHubHeartbeat();
          this.focusSub?.dispose();
          this.focusSub = vscode.window.onDidChangeWindowState((winState) => {
            if (winState.focused && this.hub && this.projectSlug) {
              void notifyHubWindowFocus(this.hub, this.projectSlug);
            }
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          hubFailure = `IDEConnect Hub error: ${message}.`;
          this.log.error(hubFailure);
        }
      }

      // Respect the user's selected public tunnel provider; never silently fall back to localhost.
      if (publicEnabled && !usedPublicTunnel) {
        const failures: string[] = hubFailure ? [hubFailure] : [];
        const attempt = await this.tryDirectTunnel(
          publicProvider,
          this.mcp.port,
          config,
          authtoken,
        );
        if (attempt.ok) {
          usedPublicTunnel = true;
          if (failures.length > 0 || attempt.note) {
            const message = [...failures, attempt.note].filter(Boolean).join(" ");
            this.log.warn(message);
            if (attempt.note) {
              this.lastWarning = message;
            }
          }
        } else {
          failures.push(attempt.reason);
          throw new Error(failures.join(" "));
        }
      } else if (hubFailure && !publicEnabled) {
        this.lastWarning = `${hubFailure} Using direct localhost MCP URL.`;
      }

      if (!usedPublicTunnel) {
        this.connectorUrl = this.localConnectorUrl;
        this.connectionMode = "local";
        this.publicProvider = undefined;
      }

      this.syncTunnelHost();
      this.applyConnectedUi(usedPublicTunnel);
      if (usedPublicTunnel) {
        this.noteConnectorUrl(this.connectorUrl);
        this.startHealthLoop();
      } else {
        this.stopHealthLoop();
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      this.log.error(message);
      await this.stopInternal();
      this.statusBar.setStatus("error", message);
      this.panel.update();
      vscode.window.showErrorMessage(`IDEConnect failed to start: ${message}`);
    } finally {
      this.starting = false;
      this.panel.update();
    }
  }

  /**
   * Remembers the public URL across restarts and tells you when it changed, because every chat
   * still pointing at the old address will fail until you update it.
   */
  private urlChanged = false;

  private noteConnectorUrl(url: string | undefined): void {
    if (!url) {
      return;
    }
    const key = "ideconnect.lastPublicUrl";
    const previous = this.context.globalState.get<string>(key);
    void this.context.globalState.update(key, url);
    if (!detectUrlChange(previous, url)) {
      return;
    }
    this.log.warn(`Public URL changed: ${previous} -> ${url}`);
    this.urlChanged = true;
    this.lastWarning =
      "Public URL changed. Update it in every connected chat (Grok, Gemini, ChatGPT…). A ngrok static domain keeps it stable.";
    this.panel.update();
    void this.services.audit
      .record({
        operation: "tunnel.urlChanged",
        result: "ALLOWED",
        decision: "policy",
        detail: "Public URL changed; connected chats must be updated",
      })
      .catch(() => undefined);
    void vscode.window
      .showWarningMessage(this.lastWarning, "Copy new URL", "Open ngrok docs")
      .then((c) => {
        if (c === "Copy new URL") {
          void this.copyConnectorUrl();
        } else if (c === "Open ngrok docs") {
          void vscode.env.openExternal(vscode.Uri.parse(SETUP_DOCS_URL));
        }
      });
  }

  /** Lets the MCP server accept browser requests (OAuth sign-in form) from the public tunnel host. */
  private syncTunnelHost(): void {
    let host: string | undefined;
    if (this.connectionMode === "public" && this.connectorUrl) {
      try {
        host = new URL(this.connectorUrl).hostname;
      } catch {
        host = undefined;
      }
    }
    this.mcp?.setTunnelHost(host);
  }

  /** Starts one public tunnel directly on the MCP port; sets connector state on success. */
  private async tryDirectTunnel(
    provider: PublicTunnelProvider,
    port: number,
    config: vscode.WorkspaceConfiguration,
    authtoken: string | undefined,
  ): Promise<{ ok: true; note?: string } | { ok: false; reason: string }> {
    try {
      if (provider === "cloudflare") {
        const { startCloudflareQuickTunnel } = await import("./cloudflare/quickTunnel.js");
        this.tunnel = await startCloudflareQuickTunnel(
          port,
          this.log,
          config.get<string>("cloudflared.path", ""),
          (reason) => {
            this.lastWarning = `${reason} Using localhost MCP URL.`;
            this.log.warn(this.lastWarning);
            this.connectorUrl = this.localConnectorUrl;
            this.connectionMode = "local";
            if (this.localConnectorUrl) {
              this.statusBar.setStatus("local", this.localConnectorUrl);
            }
            this.panel.update();
            void vscode.window.showWarningMessage(`IDEConnect: ${this.lastWarning}`);
          },
        );
        this.connectorUrl = this.tunnel.connectorUrl;
        this.connectionMode = "public";
        this.publicProvider = "cloudflare";
        this.log.info(
          "Cloudflare quick tunnel: development/testing only (200 concurrent request limit; SSE not supported). The URL changes on every start; use an ngrok static domain for a permanent address.",
        );
        return { ok: true };
      }

      if (!authtoken) {
        return { ok: false, reason: "ngrok authtoken not set." };
      }
      const staticDomain = resolveNgrokStaticDomain(config.get<string>("ngrok.domain", ""));
      if (staticDomain) {
        this.log.info(
          `Static domain: configured (${staticDomainSource(config)}) → ${staticDomain}`,
        );
      }
      const { startNgrokTunnel } = await import("./ngrok/tunnel.js");
      this.tunnel = await startNgrokTunnel(
        port,
        {
          authtoken,
          staticDomain,
          allowEphemeralFallback: config.get<boolean>("ngrok.allowEphemeralFallback", false),
        },
        this.log,
      );
      this.connectorUrl = this.tunnel.connectorUrl;
      this.connectionMode = "public";
      this.publicProvider = "ngrok";
      const ngrokTunnel = this.tunnel as NgrokTunnelHandle;
      if (staticDomain && ngrokTunnel.domainMode === "ephemeral") {
        return {
          ok: true,
          note: `Could not bind ngrok static domain "${staticDomain}". Using ephemeral URL instead.`,
        };
      }
      return { ok: true };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.error(`${provider} tunnel failed: ${message}`);
      return {
        ok: false,
        reason: `${provider === "ngrok" ? "ngrok" : "Cloudflare tunnel"} failed: ${message}.`,
      };
    }
  }

  private applyConnectedUi(publicTunnel: boolean): void {
    const url = this.connectorUrl!;
    if (publicTunnel) {
      this.statusBar.setStatus("connected", url);
    } else {
      this.statusBar.setStatus("local", url);
    }
    this.panel.update();

    const headline = publicTunnel
      ? `IDEConnect connected (public): ${url}`
      : `IDEConnect running locally: ${url}`;

    const actions = publicTunnel
      ? ["Copy URL", "Show panel", "Open local URL"]
      : ["Copy URL", "Show panel", "Open in browser", "ngrok setup"];

    vscode.window.showInformationMessage(headline, ...actions).then((choice) => {
      if (choice === "Copy URL") {
        void this.copyConnectorUrl();
      } else if (choice === "Show panel") {
        this.showConnectorPanel();
      } else if (choice === "Open in browser" || choice === "Open local URL") {
        void this.openLocalConnector();
      } else if (choice === "ngrok setup") {
        void vscode.env.openExternal(vscode.Uri.parse(SETUP_DOCS_URL));
      }
    });

    if (this.lastWarning) {
      const isEphemeralFallback = this.lastWarning.includes("ephemeral URL");
      const warnActions = isEphemeralFallback
        ? ["Copy new Gemini config", "Open ngrok docs"]
        : ["Configure ngrok", "Open ngrok docs"];
      vscode.window.showWarningMessage(this.lastWarning, ...warnActions).then((c) => {
        if (c === "Configure ngrok") {
          void vscode.commands.executeCommand("ideconnect.configureNgrok");
        } else if (c === "Copy new Gemini config") {
          void this.copyClientConfig("gemini");
        } else if (c === "Open ngrok docs") {
          void vscode.env.openExternal(vscode.Uri.parse(SETUP_DOCS_URL));
        }
      });
    }
  }

  async stop(): Promise<void> {
    // Tearing down mid-start leaves runStart working on a disposed server; let it finish first.
    await this.startPromise?.catch(() => undefined);
    await this.stopInternal();
    this.connectorUrl = undefined;
    this.localConnectorUrl = undefined;
    this.connectionMode = undefined;
    this.publicProvider = undefined;
    this.lastError = undefined;
    this.lastWarning = undefined;
    this.statusBar.setStatus("stopped");
    this.panel.update();
    this.log.info("IDEConnect stopped by user");
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  async copyConnectorUrl(): Promise<void> {
    if (!this.connectorUrl) {
      vscode.window.showWarningMessage("IDEConnect is not connected. Start IDEConnect first.");
      return;
    }
    await vscode.env.clipboard.writeText(this.connectorUrl);
    this.urlChanged = false;
    this.panel.update();
    vscode.window.showInformationMessage("IDEConnect connector URL copied to clipboard.");
  }

  dismissWarning(): void {
    this.lastWarning = undefined;
    this.panel.update();
  }

  dismissUrlChanged(): void {
    this.urlChanged = false;
    this.panel.update();
  }

  private async resolvePreferredClientToken(): Promise<string | undefined> {
    const shared = await this.services.auth.getToken();
    if (shared) {
      return shared;
    }
    if (this.projectSlug) {
      return this.services.auth.getProjectToken(this.projectSlug);
    }
    return undefined;
  }

  async ensureOrRotateProjectToken(): Promise<void> {
    if (!this.projectSlug) {
      vscode.window.showWarningMessage("Open a workspace folder first.");
      return;
    }
    const token = await this.services.auth.rotateProjectToken(this.projectSlug);
    this.hasProjectToken = true;
    if (this.hub && this.mcp) {
      const folders = vscode.workspace.workspaceFolders;
      const primaryFolder = folders?.[0];
      if (primaryFolder) {
        const sharedToken = await this.services.auth.getToken();
        const namedValues = await this.services.auth.listNamedTokenValues();
        const gitInfo = await this.readGitSummary();
        await registerWindowWithHub(this.hub, {
          slug: this.projectSlug,
          name: primaryFolder.name,
          folder: primaryFolder.name,
          branch: gitInfo.branch,
          dirty: gitInfo.dirty,
          exposed: this.hubExposed,
          port: this.mcp.port,
          pid: process.pid,
          tokenHash: hashAuthToken(token),
          sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
          namedTokenHashes: namedValues.map(hashAuthToken),
        }).catch(() => undefined);
      }
    }
    this.panel.update();
    vscode.window.showInformationMessage(
      `Generated dedicated project token for "${this.projectSlug}". Use Copy Config or Copy Auth URL to copy it.`,
    );
  }

  /** Syncs current shared, named/OAuth, and project token hashes to the running Hub daemon. */
  async syncAuthToHub(): Promise<void> {
    const sharedToken = await this.services.auth.getToken();
    const namedValues = await this.services.auth.listNamedTokenValues();
    const projectTokenHashes: Record<string, string> = {};
    if (this.projectSlug) {
      const pTok = await this.services.auth.getProjectToken(this.projectSlug);
      if (pTok) {
        projectTokenHashes[this.projectSlug] = hashAuthToken(pTok);
      }
    }
    await syncHubAuth({
      sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
      namedTokenHashes: namedValues.map(hashAuthToken),
      projectTokenHashes,
    });
  }

  /** Full MCP URL with a per-connection URL token (never the primary token). */
  /**
   * Address for a client: the connector URL on the requested tool profile, optionally with a
   * dedicated per-client URL token (revocable on its own) for clients that cannot send headers.
   */
  async buildClientUrl(options: {
    label: string;
    profile: ToolProfile;
    useUrlToken: boolean;
  }): Promise<string | undefined> {
    if (!this.connectorUrl) {
      return undefined;
    }
    const url = profileUrl(this.connectorUrl, options.profile);
    const requireAuth = vscode.workspace
      .getConfiguration("ideconnect")
      .get<boolean>("mcp.requireAuth", true);
    if (!options.useUrlToken || !requireAuth) {
      return url;
    }
    const record = await this.services.auth.getOrCreateUrlToken(`${options.label} URL`, "full");
    await this.syncAuthToHub();
    return appendTokenToMcpUrl(url, record.token);
  }

  private primaryUrlWarned = false;

  /** Once per VS Code session: a chat is using the master token in its URL. */
  private warnPrimaryTokenInUrl(): void {
    if (this.primaryUrlWarned) {
      return;
    }
    this.primaryUrlWarned = true;
    void vscode.window
      .showWarningMessage(
        "A chat is using your master token in its URL. Replace it with a separate URL you can revoke.",
        "Copy safer URL",
      )
      .then((choice) => (choice ? this.copyAuthenticatedConnectorUrl() : undefined));
  }

  async copyAuthenticatedConnectorUrl(): Promise<void> {
    if (!this.connectorUrl) {
      vscode.window.showWarningMessage("IDEConnect is not connected. Start IDEConnect first.");
      return;
    }
    const urlRecord = await this.services.auth.getOrCreateUrlToken("URL Connector", "full");
    await this.syncAuthToHub();
    const authedUrl = appendTokenToMcpUrl(this.connectorUrl, urlRecord.token);
    await vscode.env.clipboard.writeText(authedUrl);
    vscode.window.showInformationMessage(
      "Connector URL with dedicated URL token copied. You can revoke it independently from Revoke Client Token.",
    );
  }

  /** Copies a full self-contained setup prompt for AI chatbots (ChatGPT, Claude, Gemini, Kimi, etc.). */
  async copySetupPrompt(): Promise<void> {
    if (!this.connectorUrl) {
      vscode.window.showWarningMessage("IDEConnect is not connected. Start IDEConnect first.");
      return;
    }
    const { readHubRegistry } = await import("./hub/registry.js");
    const reg = await readHubRegistry().catch(() => ({ version: 1 as const, windows: {} }));
    const openProjects = Object.values(reg.windows).map((w) => ({
      slug: w.slug,
      name: w.name,
      branch: w.branch,
      exposed: w.exposed,
    }));
    const folders = vscode.workspace.workspaceFolders;
    const promptText = buildAiSetupPrompt({
      endpointUrl: this.connectorUrl,
      projectSlug: this.projectSlug,
      projectName: folders?.[0]?.name,
      lockedProjectUrl: this.lockedProjectUrl,
      openProjects,
    });
    await vscode.env.clipboard.writeText(promptText);
    vscode.window.showInformationMessage(
      "Starter prompt copied. It contains no password. Add the connector first, then paste this into the chat.",
    );
  }

  /** Copies a ready-to-paste MCP config snippet for the specified client. */
  async copyClientConfig(target: McpClientConfigTarget): Promise<void> {
    if (!this.connectorUrl) {
      vscode.window.showWarningMessage("IDEConnect is not connected. Start IDEConnect first.");
      return;
    }

    const requireAuth = vscode.workspace
      .getConfiguration("ideconnect")
      .get<boolean>("mcp.requireAuth", true);
    let token: string | undefined;

    if (requireAuth) {
      token = await this.resolvePreferredClientToken();
      if (!token) {
        vscode.window.showWarningMessage("IDEConnect authentication token is not available.");
        return;
      }
    }

    const meta = CLIENT_CONFIG_META[target];
    const config = vscode.workspace.getConfiguration("ideconnect");
    const geminiTrust =
      target === "gemini" ? config.get<boolean>("clients.geminiTrust", false) : undefined;
    const configText = buildClientMcpConfig(target, {
      endpointUrl: this.connectorUrl,
      token,
      ...(target === "gemini" ? { timeoutMs: 120_000, trust: geminiTrust } : {}),
    });
    await vscode.env.clipboard.writeText(configText);
    vscode.window.showInformationMessage(
      `${meta.label} MCP config copied to clipboard. Paste into ${meta.targetFile}.`,
    );
  }

  /** Copies a ready-to-paste Gemini CLI (`~/.gemini/settings.json`) MCP config snippet. */
  async copyGeminiConfig(): Promise<void> {
    await this.copyClientConfig("gemini");
  }

  /** Copies a low-token Gemini CLI MCP config snippet with includeTools scoped to the lite profile. */
  async copyGeminiLowTokenConfig(): Promise<void> {
    if (!this.connectorUrl) {
      vscode.window.showWarningMessage("IDEConnect is not connected. Start IDEConnect first.");
      return;
    }
    const config = vscode.workspace.getConfiguration("ideconnect");
    const requireAuth = config.get<boolean>("mcp.requireAuth", true);
    const token = requireAuth ? await this.resolvePreferredClientToken() : undefined;
    if (requireAuth && !token) {
      vscode.window.showWarningMessage("IDEConnect authentication token is not available.");
      return;
    }
    const configText = buildClientMcpConfig("gemini", {
      endpointUrl: this.connectorUrl,
      token,
      timeoutMs: 120_000,
      trust: config.get<boolean>("clients.geminiTrust", false),
      includeToolsProfile: "lite",
    });
    await vscode.env.clipboard.writeText(configText);
    vscode.window.showInformationMessage(
      "Low-token Gemini CLI MCP config (lite profile) copied to clipboard. Paste into ~/.gemini/settings.json.",
    );
  }

  /** Creates a GEMINI.md instruction file in the primary workspace root. */
  async createGeminiMd(): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!root) {
      vscode.window.showWarningMessage("Open a workspace folder first.");
      return;
    }
    const uri = vscode.Uri.joinPath(root.uri, "GEMINI.md");
    try {
      await vscode.workspace.fs.stat(uri);
      const overwrite = await vscode.window.showWarningMessage(
        "GEMINI.md already exists in this workspace. Overwrite it?",
        "Overwrite",
        "Cancel",
      );
      if (overwrite !== "Overwrite") {
        return;
      }
    } catch {
      // file does not exist yet
    }
    await vscode.workspace.fs.writeFile(uri, Buffer.from(buildGeminiMdTemplate(), "utf8"));
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: true });
    vscode.window.showInformationMessage("Created GEMINI.md with IDEConnect best-practice rules.");
  }

  /** Exports a ready-to-upload `vscode-ideconnect.kplugin` bundle for Kimi. */
  async exportKimiPlugin(): Promise<void> {
    if (!this.connectorUrl) {
      vscode.window.showWarningMessage("IDEConnect is not connected. Start IDEConnect first.");
      return;
    }

    const requireAuth = vscode.workspace
      .getConfiguration("ideconnect")
      .get<boolean>("mcp.requireAuth", true);
    let token: string | undefined;

    if (requireAuth) {
      token = await this.resolvePreferredClientToken();
      if (!token) {
        vscode.window.showWarningMessage("IDEConnect authentication token is not available.");
        return;
      }
    }

    let authMode: "token" | "oauth" = token ? "token" : "oauth";
    if (token) {
      const picked = await vscode.window.showQuickPick(
        [
          {
            label: "Token in URL (Quickest)",
            description: "Embeds ?access_token=... in kimi.plugin.json",
            mode: "token" as const,
          },
          {
            label: "OAuth 2.1 (No token in manifest)",
            description: "Uses bare /mcp URL so Kimi discovers IDEConnect OAuth endpoints",
            mode: "oauth" as const,
          },
        ],
        {
          title: "Export Kimi Plugin (.kplugin)",
          placeHolder: "Choose how Kimi should authenticate to IDEConnect",
        },
      );
      if (!picked) {
        return;
      }
      authMode = picked.mode;
    }

    const defaultUri = vscode.Uri.file(
      path.join(os.homedir(), "Downloads", "vscode-ideconnect.kplugin"),
    );
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { "Kimi Plugin": ["kplugin"] },
      saveLabel: "Export .kplugin",
    });
    if (!saveUri) {
      return;
    }

    if (authMode === "token") {
      // A separate URL token, so the plugin file never carries the master token.
      token = (await this.services.auth.getOrCreateUrlToken("Kimi URL", "full")).token;
      await this.syncAuthToHub();
    }
    const archive = buildKimiPluginArchive({
      endpointUrl: this.connectorUrl,
      token,
      authMode,
    });
    await vscode.workspace.fs.writeFile(saveUri, archive);

    const action = await vscode.window.showInformationMessage(
      `Exported ${path.basename(saveUri.fsPath)}! Upload it in Kimi → Plugins → Custom Plugin.`,
      "Reveal File",
    );
    if (action === "Reveal File") {
      await vscode.commands.executeCommand("revealFileInOS", saveUri);
    }
  }

  async getProjectContext(): Promise<ProjectContext> {
    return this.services.context.getContext();
  }

  async copyHandoffPrompt(): Promise<void> {
    const project = await this.services.context.getContext();
    const [gitBranch, gitStatus] = await Promise.all([
      this.services.git?.branch().catch(() => undefined),
      this.services.git?.status().catch(() => undefined),
    ]);
    const prompt = buildHandoffPrompt(project, { gitBranch, gitStatus });
    await vscode.env.clipboard.writeText(prompt);
    vscode.window.showInformationMessage(
      "AI handoff prompt copied! Paste it into Grok, Gemini, ChatGPT, or Claude to continue.",
    );
  }

  async continueInAnotherChat(): Promise<void> {
    const project = await this.services.context.getContext();
    const [gitBranch, gitStatus] = await Promise.all([
      this.services.git?.branch().catch(() => undefined),
      this.services.git?.status().catch(() => undefined),
    ]);
    const prompt = buildHandoffPrompt(project, { gitBranch, gitStatus });
    await vscode.env.clipboard.writeText(prompt);
    const picked = await vscode.window.showQuickPick(
      CONTINUE_CHAT_TARGETS.map((t) => ({ label: t.label, description: t.url, url: t.url })),
      {
        title: "Continue in another chat",
        placeHolder: "Handoff prompt copied. Pick a chat site to open and paste it.",
      },
    );
    if (picked) {
      await vscode.env.openExternal(vscode.Uri.parse(picked.url));
    }
  }

  async updateProjectContextFromUi(patch: {
    projectSummary?: string;
    currentObjective?: string;
    activeTask?: string;
    taskStatus?: "pending" | "in_progress" | "done";
    todos?: string[];
    conventions?: string;
  }): Promise<ProjectContext> {
    return this.services.context.updateContext(patch, "User (VS Code)");
  }

  async clearProjectContext(): Promise<void> {
    await this.services.context.clearContext();
    this.panel.update();
    vscode.window.showInformationMessage("Cleared shared project context for this workspace.");
  }

  async openProjectContextPanel(): Promise<void> {
    this.panel.showAtStep(this.getPanelState(), "context");
  }

  async testConnection(): Promise<void> {
    if (!this.localConnectorUrl || !this.mcp) {
      vscode.window.showWarningMessage("IDEConnect is not running. Start IDEConnect first.");
      return;
    }

    const requireAuth = vscode.workspace
      .getConfiguration("ideconnect")
      .get<boolean>("mcp.requireAuth", true);
    const token = requireAuth ? await this.services.auth.getToken() : undefined;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const localResult = await probeMcpEndpoint(this.localConnectorUrl, headers);
    if (!localResult.ok) {
      vscode.window.showErrorMessage(
        `IDEConnect self-test failed (${localResult.layer ?? "local"}): ${localResult.error}`,
      );
      return;
    }

    const parts = [
      `Local MCP OK (${localResult.toolCount ?? "?"} tools, ${localResult.latencyMs}ms)`,
    ];
    if (
      this.connectionMode === "public" &&
      this.connectorUrl &&
      this.connectorUrl !== this.localConnectorUrl
    ) {
      const tunnelResult = await probeMcpEndpoint(this.connectorUrl, headers);
      if (!tunnelResult.ok) {
        vscode.window.showWarningMessage(
          `IDEConnect self-test: ${parts[0]}, but ${tunnelResult.layer ?? "tunnel"} failed (${tunnelResult.error}).`,
        );
        return;
      }
      parts.push(`Public tunnel OK (${tunnelResult.latencyMs}ms)`);
    }

    vscode.window.showInformationMessage(`IDEConnect self-test passed: ${parts.join(" · ")}`);
  }

  async dispose(): Promise<void> {
    if (this.turboTimer) {
      clearInterval(this.turboTimer);
      this.turboTimer = undefined;
    }
    this.statusBar.setTurbo(false);
    await this.stopInternal();
  }

  private startHealthLoop(): void {
    this.stopHealthLoop();
    this.lastHealthTickAt = Date.now();
    this.consecutiveTunnelFailures = 0;

    this.healthLoopTimer = setInterval(() => {
      const now = Date.now();
      const gap = now - this.lastHealthTickAt;
      this.lastHealthTickAt = now;
      if (gap > 60_000) {
        this.log.info(
          `Sleep/resume detected (${Math.round(gap / 1000)}s gap), probing connection…`,
        );
      }
      void this.runHealthProbe();
    }, 30_000);
    this.healthLoopTimer.unref?.();
  }

  private stopHealthLoop(): void {
    if (this.healthLoopTimer) {
      clearInterval(this.healthLoopTimer);
      this.healthLoopTimer = undefined;
    }
    this.consecutiveTunnelFailures = 0;
  }

  private async runHealthProbe(): Promise<void> {
    if (!this.mcp || !this.localConnectorUrl || this.reconnectingTunnel) {
      return;
    }
    if (
      this.connectionMode !== "public" ||
      !this.connectorUrl ||
      this.connectorUrl === this.localConnectorUrl
    ) {
      return;
    }

    const healthUrl = `${new URL(this.connectorUrl).origin}/healthz`;
    try {
      const res = await nodeFetch(healthUrl, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) {
        if (this.consecutiveTunnelFailures > 0) {
          this.consecutiveTunnelFailures = 0;
          this.statusBar.setStatus("connected", this.connectorUrl);
        }
        return;
      }
    } catch {
      // probe failed
    }

    this.consecutiveTunnelFailures++;
    if (this.consecutiveTunnelFailures >= 2) {
      await this.restartTunnelOnly();
    }
  }

  private async restartTunnelOnly(): Promise<void> {
    if (this.reconnectingTunnel || !this.mcp || !this.localConnectorUrl) {
      return;
    }
    this.reconnectingTunnel = true;
    this.statusBar.setStatus("reconnecting", this.connectorUrl);
    this.log.warn("Public tunnel health check failed; restarting tunnel…");

    try {
      const config = vscode.workspace.getConfiguration("ideconnect");
      const hubEnabled = config.get<boolean>("hub.enabled", true);
      if (hubEnabled && this.projectSlug) {
        const publicProvider = config.get<PublicTunnelProvider>("public.provider", "ngrok");
        const authtoken = await resolveNgrokAuthtokenSecure(
          this.context,
          config.get<string>("ngrok.authtoken", ""),
        );
        const staticDomain = resolveNgrokStaticDomain(config.get<string>("ngrok.domain", ""));
        const sharedToken = await this.services.auth.getToken();
        const projectToken = await this.services.auth.getProjectToken(this.projectSlug);
        const namedValues = await this.services.auth.listNamedTokenValues();
        const hubInfo = await ensureHubRunning({
          extensionPath: this.context.extensionPath,
          port: config.get<number>("hub.port", 39393),
          requireAuth: config.get<boolean>("mcp.requireAuth", true),
          sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
          namedTokenHashes: namedValues.map(hashAuthToken),
          routeRootToFocusedWindow: config.get<boolean>("hub.routeRootToFocusedWindow", false),
          publicEnabled: config.get<boolean>("ngrok.enabled", true),
          publicProvider,
          ngrokAuthtoken: authtoken,
          ngrokStaticDomain: staticDomain,
          ngrokAllowEphemeralFallback: config.get<boolean>("ngrok.allowEphemeralFallback", false),
          cloudflaredPath: config.get<string>("cloudflared.path", ""),
        });
        this.hub = hubInfo;
        const primaryFolder = vscode.workspace.workspaceFolders?.[0];
        if (primaryFolder) {
          const gitInfo = await this.readGitSummary();
          const regResult = await registerWindowWithHub(hubInfo, {
            slug: this.projectSlug,
            name: primaryFolder.name,
            folder: primaryFolder.name,
            branch: gitInfo.branch,
            dirty: gitInfo.dirty,
            exposed: this.hubExposed,
            port: this.mcp.port,
            pid: process.pid,
            tokenHash: projectToken ? hashAuthToken(projectToken) : undefined,
            sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
            namedTokenHashes: namedValues.map(hashAuthToken),
          });
          this.localConnectorUrl = `${regResult.localBaseUrl}/mcp`;
          this.lockedProjectUrl = `${regResult.publicUrl ?? regResult.localBaseUrl}/p/${this.projectSlug}/mcp`;
          this.connectorUrl = regResult.publicUrl
            ? `${regResult.publicUrl}/mcp`
            : this.localConnectorUrl;
        }
        this.consecutiveTunnelFailures = 0;
        this.syncTunnelHost();
        this.statusBar.setStatus("connected", this.connectorUrl);
        this.panel.update();
        this.log.info(`Hub reconnected: ${this.connectorUrl}`);
        this.noteConnectorUrl(this.connectorUrl);
        return;
      }

      if (this.tunnel) {
        await this.tunnel.stop().catch(() => undefined);
        this.tunnel = undefined;
      }
      const configuredProvider = config.get<PublicTunnelProvider>("public.provider", "ngrok");
      const authtoken = await resolveNgrokAuthtokenSecure(
        this.context,
        config.get<string>("ngrok.authtoken", ""),
      );
      // Restart whatever was actually running (startup may have fallen back to Cloudflare),
      // then the other provider, instead of blindly using the configured one.
      const order = restartProviderOrder(
        this.publicProvider,
        configuredProvider,
        Boolean(authtoken),
      );
      const failures: string[] = [];
      let restarted = false;
      for (const provider of order) {
        const attempt = await this.tryDirectTunnel(provider, this.mcp.port, config, authtoken);
        if (attempt.ok) {
          restarted = true;
          break;
        }
        failures.push(attempt.reason);
      }
      if (!restarted) {
        throw new Error(failures.join(" ") || "no public tunnel provider available");
      }
      this.consecutiveTunnelFailures = 0;
      this.syncTunnelHost();
      this.statusBar.setStatus("connected", this.connectorUrl);
      this.panel.update();
      this.log.info(`Public tunnel reconnected: ${this.connectorUrl}`);
      this.noteConnectorUrl(this.connectorUrl);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log.error(`Tunnel reconnect failed: ${msg}`);
      this.statusBar.setStatus("error", msg);
    } finally {
      this.reconnectingTunnel = false;
    }
  }

  private async readGitSummary(): Promise<{ branch?: string; dirty?: boolean }> {
    try {
      const branch = (await this.services.git?.branch())?.trim() || undefined;
      const status = (await this.services.git?.status())?.trim() ?? "";
      return { branch, dirty: status.length > 0 };
    } catch {
      return {};
    }
  }

  private async getCachedGitSummary(
    forceRefresh = false,
  ): Promise<{ branch?: string; dirty?: boolean }> {
    const now = Date.now();
    if (!forceRefresh && this.cachedGitSummary && now < this.cachedGitSummary.expiresAt) {
      return this.cachedGitSummary.value;
    }
    const value = await this.readGitSummary();
    this.cachedGitSummary = { value, expiresAt: now + 60_000 };
    return value;
  }

  private startHubHeartbeat(): void {
    this.stopHubHeartbeat();
    this.windowFocusDisposable = vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        this.cachedGitSummary = undefined;
      }
    });
    this.hubHeartbeatTimer = setInterval(() => {
      if (!this.hub || !this.projectSlug || !this.mcp) {
        return;
      }
      void (async () => {
        const gitInfo = await this.getCachedGitSummary();
        const ok = await sendHubHeartbeat(this.hub!, {
          slug: this.projectSlug!,
          branch: gitInfo.branch,
          dirty: gitInfo.dirty,
          exposed: this.hubExposed,
        });
        if (!ok && this.mcp && this.projectSlug) {
          // Hub restarted or lost our entry; re-register
          const primaryFolder = vscode.workspace.workspaceFolders?.[0];
          if (primaryFolder) {
            const config = vscode.workspace.getConfiguration("ideconnect");
            const sharedToken = await this.services.auth.getToken();
            const projectToken = await this.services.auth.getProjectToken(this.projectSlug);
            const namedValues = await this.services.auth.listNamedTokenValues();
            const authtoken = await resolveNgrokAuthtokenSecure(
              this.context,
              config.get<string>("ngrok.authtoken", ""),
            );
            const hubInfo = await ensureHubRunning({
              extensionPath: this.context.extensionPath,
              port: config.get<number>("hub.port", 39393),
              requireAuth: config.get<boolean>("mcp.requireAuth", true),
              sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
              namedTokenHashes: namedValues.map(hashAuthToken),
              routeRootToFocusedWindow: false,
              publicEnabled: config.get<boolean>("ngrok.enabled", true),
              publicProvider: config.get<PublicTunnelProvider>("public.provider", "ngrok"),
              ngrokAuthtoken: authtoken,
              ngrokStaticDomain: resolveNgrokStaticDomain(config.get<string>("ngrok.domain", "")),
              ngrokAllowEphemeralFallback: config.get<boolean>(
                "ngrok.allowEphemeralFallback",
                false,
              ),
              cloudflaredPath: config.get<string>("cloudflared.path", ""),
            });
            this.hub = hubInfo;
            await registerWindowWithHub(hubInfo, {
              slug: this.projectSlug,
              name: primaryFolder.name,
              folder: primaryFolder.name,
              branch: gitInfo.branch,
              dirty: gitInfo.dirty,
              exposed: this.hubExposed,
              port: this.mcp.port,
              pid: process.pid,
              tokenHash: projectToken ? hashAuthToken(projectToken) : undefined,
              sharedTokenHash: sharedToken ? hashAuthToken(sharedToken) : undefined,
              namedTokenHashes: namedValues.map(hashAuthToken),
            }).catch(() => undefined);
          }
        }
      })();
    }, 5_000);
    this.hubHeartbeatTimer.unref?.();
  }

  private stopHubHeartbeat(): void {
    this.windowFocusDisposable?.dispose();
    this.windowFocusDisposable = undefined;
    if (this.hubHeartbeatTimer) {
      clearInterval(this.hubHeartbeatTimer);
      this.hubHeartbeatTimer = undefined;
    }
  }

  async toggleProjectExposure(): Promise<void> {
    if (!this.projectSlug) {
      vscode.window.showWarningMessage("Open a workspace folder first.");
      return;
    }
    this.hubExposed = !this.hubExposed;
    await this.context.globalState.update(
      `ideconnect.exposed.${this.projectSlug}`,
      this.hubExposed,
    );
    if (this.hub) {
      await setHubProjectExposure(this.hub, this.projectSlug, this.hubExposed);
    }
    this.panel.update();
    vscode.window.showInformationMessage(
      this.hubExposed
        ? `Project "${this.projectSlug}" is now exposed to AI clients.`
        : `Project "${this.projectSlug}" is now hidden from AI clients.`,
    );
  }

  async openWorktreeAsProject(): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!root) {
      vscode.window.showWarningMessage("Open a git repository folder first.");
      return;
    }
    const branch = (
      await vscode.window.showInputBox({
        prompt: "Branch name for the new git worktree",
        placeHolder: "feat/parallel-task",
      })
    )?.trim();
    if (!branch) {
      return;
    }
    const { runShellCommand } = await import("./execution/commandRunner.js");
    const safeDirName = `${root.name}-${branch.replace(/[^a-zA-Z0-9._-]+/g, "-")}`;
    const targetPath = path.resolve(root.uri.fsPath, "..", safeDirName);
    const checkBranch = await runShellCommand({
      command: `git rev-parse --verify "${branch}"`,
      cwd: root.uri.fsPath,
      timeoutMs: 10_000,
      limits: this.services.executionLimits,
    });
    const cmd =
      checkBranch.exitCode === 0
        ? `git worktree add "${targetPath}" "${branch}"`
        : `git worktree add -b "${branch}" "${targetPath}"`;
    const res = await runShellCommand({
      command: cmd,
      cwd: root.uri.fsPath,
      timeoutMs: 20_000,
      limits: this.services.executionLimits,
    });
    if (res.exitCode !== 0) {
      vscode.window.showErrorMessage(`Failed to create git worktree: ${res.stderr || res.stdout}`);
      return;
    }
    await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(targetPath), true);
  }

  private async stopInternal(): Promise<void> {
    this.stopHealthLoop();
    this.stopHubHeartbeat();
    this.focusSub?.dispose();
    this.focusSub = undefined;
    this.lockedProjectUrl = undefined;
    if (this.hub && this.projectSlug) {
      await unregisterWindowFromHub(this.hub, this.projectSlug, process.pid);
      this.hub = undefined;
    }
    this.services.disposeExecution();
    if (this.tunnel) {
      await this.tunnel.stop();
      this.tunnel = undefined;
    }
    if (this.mcp) {
      await this.mcp.stop();
      this.mcp = undefined;
    }
  }
}
