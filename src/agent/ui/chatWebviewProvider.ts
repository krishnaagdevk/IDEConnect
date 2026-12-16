import { randomBytes, randomUUID } from "node:crypto";
import * as vscode from "vscode";
import type { AppServices } from "../../core/appServices.js";
import type { Logger } from "../../logger.js";
import type { McpToolBridge } from "../toolBridge.js";
import type { AgentProviderId } from "../createProvider.js";
import {
  ACTIVE_CONVERSATION_ID_KEY,
  CONVERSATION_LIST_KEY,
  CONVERSATION_STATE_KEY,
  PLAN_MODE_STATE_KEY,
  deleteConversation,
  deriveConversationTitle,
  migrateLegacyConversation,
  renameConversation,
  upsertConversation,
  type StoredConversation,
} from "../conversationStore.js";
import { globWorkspaceFiles } from "../../workspace/glob.js";
import { DEFAULT_MODELS, MODEL_PRESETS, contextWindowFor, explicitSetting } from "../modelInfo.js";
import { resolveAtMentions } from "./atMentions.js";
import { ChatViewStateController } from "./chatViewController.js";
import { renderMarkdown } from "./markdown.js";

const EDIT_TOOLS = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "apply_and_verify",
  "create_file",
  "insert_lines",
  "replace_range",
  "replace_symbol",
  "format_file",
  "restore_file_version",
]);

export class AgentChatWebviewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private readonly controller = new ChatViewStateController();
  private conversations: StoredConversation[] = [];
  private activeConversationId: string = randomUUID();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly services: AppServices,
    private readonly log: Logger,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.buildHtml(webviewView.webview);
    if (!this.controller.state.turns.length) {
      this.conversations = migrateLegacyConversation(
        this.context.workspaceState.get(CONVERSATION_STATE_KEY),
        this.context.workspaceState.get(CONVERSATION_LIST_KEY),
      );
      const savedActiveId = this.context.workspaceState.get<string>(ACTIVE_CONVERSATION_ID_KEY);
      const target =
        this.conversations.find((c) => c.id === savedActiveId) ?? this.conversations[0];
      if (target) {
        this.activeConversationId = target.id;
        this.controller.restore(target.snapshot);
      } else {
        const savedPlan = this.context.workspaceState.get<boolean>(PLAN_MODE_STATE_KEY);
        if (typeof savedPlan === "boolean") {
          this.controller.setPlanMode(savedPlan);
        }
      }
    }

    webviewView.webview.onDidReceiveMessage((msg: Record<string, unknown>) => {
      void this.handleWebviewMessage(msg);
    });
    this.postState();
    this.postConfig();
    this.postConversations();
  }

  private async handleWebviewMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "send" && typeof msg.text === "string" && msg.text.trim()) {
      if (this.controller.state.running) {
        this.controller.queueMessage(msg.text.trim());
        this.postState();
        return;
      }
      await this.handleUserPrompt(msg.text.trim());
    } else if (type === "removeQueuedMessage" && typeof msg.id === "string") {
      this.controller.removeQueuedMessage(msg.id);
      this.postState();
    } else if (type === "stop") {
      this.controller.cancelRun();
      this.postState();
    } else if (type === "newChat") {
      if (!this.controller.state.running) {
        this.activeConversationId = randomUUID();
        this.controller.reset();
        await this.context.workspaceState.update(
          ACTIVE_CONVERSATION_ID_KEY,
          this.activeConversationId,
        );
        this.postState();
        this.postConversations();
      }
    } else if (type === "selectConversation" && typeof msg.id === "string") {
      if (!this.controller.state.running) {
        const found = this.conversations.find((c) => c.id === msg.id);
        if (found) {
          this.activeConversationId = found.id;
          this.controller.restore(found.snapshot);
          await this.context.workspaceState.update(
            ACTIVE_CONVERSATION_ID_KEY,
            this.activeConversationId,
          );
          this.postState();
          this.postConversations();
        }
      }
    } else if (type === "renameConversation" && typeof msg.id === "string") {
      if (!this.controller.state.running) {
        const current = this.conversations.find((c) => c.id === msg.id);
        const nextTitle =
          typeof msg.title === "string"
            ? msg.title
            : await vscode.window.showInputBox({
                title: "Rename conversation",
                value: current?.title ?? "",
              });
        if (nextTitle && nextTitle.trim()) {
          this.conversations = renameConversation(this.conversations, msg.id, nextTitle);
          await this.context.workspaceState.update(CONVERSATION_LIST_KEY, this.conversations);
          this.postConversations();
        }
      }
    } else if (type === "deleteConversation" && typeof msg.id === "string") {
      if (!this.controller.state.running) {
        this.conversations = deleteConversation(this.conversations, msg.id);
        await this.context.workspaceState.update(CONVERSATION_LIST_KEY, this.conversations);
        if (msg.id === this.activeConversationId) {
          const next = this.conversations[0];
          if (next) {
            this.activeConversationId = next.id;
            this.controller.restore(next.snapshot);
          } else {
            this.activeConversationId = randomUUID();
            this.controller.reset();
          }
          await this.context.workspaceState.update(
            ACTIVE_CONVERSATION_ID_KEY,
            this.activeConversationId,
          );
          this.postState();
        }
        this.postConversations();
      }
    } else if (type === "restoreCheckpoint") {
      await this.handleRestoreCheckpoint();
    } else if (type === "setKey") {
      await vscode.commands.executeCommand("ideconnect.setAgentApiKey");
    } else if (type === "setPlanMode") {
      this.controller.setPlanMode(Boolean(msg.enabled));
      await this.context.workspaceState.update(PLAN_MODE_STATE_KEY, this.controller.state.planMode);
      await this.save();
      this.postState();
    } else if (type === "approvePlan") {
      if (!this.controller.state.running) {
        this.controller.approvePlan();
        await this.context.workspaceState.update(PLAN_MODE_STATE_KEY, false);
        this.postState();
        await this.handleUserPrompt("Plan approved. Carry it out.");
      }
    } else if (type === "fileSearch") {
      const q = typeof msg.query === "string" ? msg.query.trim() : "";
      const fsApi = this.services.workspace?.primary;
      if (!fsApi) {
        void this.view?.webview.postMessage({ type: "fileSearchResults", files: [] });
        return;
      }
      try {
        const pattern = q ? `**/*${q}*` : "**/*";
        const res = await globWorkspaceFiles(fsApi, pattern, {
          maxResults: 20,
          allowSensitive: false,
        });
        void this.view?.webview.postMessage({ type: "fileSearchResults", files: res.files });
      } catch {
        void this.view?.webview.postMessage({ type: "fileSearchResults", files: [] });
      }
    } else if (type === "setModel") {
      const cfg = vscode.workspace.getConfiguration("ideconnect");
      if (typeof msg.provider === "string" && msg.provider) {
        await cfg.update("agent.provider", msg.provider, vscode.ConfigurationTarget.Global);
      }
      if (typeof msg.model === "string") {
        await cfg.update("agent.model", msg.model, vscode.ConfigurationTarget.Global);
      }
      this.postConfig();
    } else if (type === "openToolFile" && typeof msg.path === "string") {
      await this.handleOpenToolFile(msg.path, typeof msg.toolName === "string" ? msg.toolName : "");
    } else if (type === "answerQuestion" && typeof msg.id === "string") {
      this.controller.answerQuestion(msg.id, typeof msg.answer === "string" ? msg.answer : "");
      this.postState();
    } else if (type === "resolveApproval" && typeof msg.id === "string") {
      this.controller.resolveApproval(
        msg.id,
        typeof msg.choice === "string" ? msg.choice : undefined,
      );
      this.postState();
    } else if (
      type === "keepFile" &&
      typeof msg.turnId === "string" &&
      typeof msg.path === "string"
    ) {
      this.controller.markFileKept(msg.turnId, msg.path);
      await this.save();
      this.postState();
    } else if (
      type === "undoFile" &&
      typeof msg.turnId === "string" &&
      typeof msg.path === "string"
    ) {
      await this.handleUndoFile(msg.turnId, msg.path);
    } else if (type === "openDiff" && typeof msg.path === "string") {
      await this.handleOpenToolFile(msg.path, "edit_file");
    } else if (type === "restoreTurnCheckpoint" && typeof msg.checkpointId === "string") {
      await this.handleRestoreCheckpoint(msg.checkpointId);
    }
  }

  private async handleOpenToolFile(relPath: string, toolName: string): Promise<void> {
    if (!this.services.security) {
      return;
    }
    try {
      const validated = await this.services.security.validateRead(relPath);
      const absPath = await validated.fs.resolveRelativePath(validated.relativePath);
      const uri = vscode.Uri.file(absPath);
      if (EDIT_TOOLS.has(toolName)) {
        try {
          await vscode.commands.executeCommand("ideconnect.history.showForFile", uri);
          return;
        } catch {
          // fall back to opening the file directly
        }
      }
      await vscode.window.showTextDocument(uri);
    } catch {
      // invalid or missing file: ignore silently
    }
  }

  private postConfig(): void {
    const cfg = vscode.workspace.getConfiguration("ideconnect");
    void this.view?.webview.postMessage({
      type: "config",
      provider: cfg.get<string>("agent.provider", "gemini"),
      model: cfg.get<string>("agent.model", ""),
    });
  }

  /** Keeps the conversation across reloads. Stored with the workspace, on this machine only. */
  private async save(): Promise<void> {
    const empty = this.controller.state.turns.length === 0;
    try {
      if (!empty) {
        const snap = this.controller.snapshot();
        const existing = this.conversations.find((c) => c.id === this.activeConversationId);
        const title = existing?.title || deriveConversationTitle(this.controller.state.turns);
        this.conversations = upsertConversation(this.conversations, {
          id: this.activeConversationId,
          title,
          updatedAt: Date.now(),
          snapshot: snap,
        });
        await this.context.workspaceState.update(CONVERSATION_LIST_KEY, this.conversations);
        await this.context.workspaceState.update(
          ACTIVE_CONVERSATION_ID_KEY,
          this.activeConversationId,
        );
        await this.context.workspaceState.update(CONVERSATION_STATE_KEY, snap);
      }
      this.postConversations();
    } catch (err) {
      this.log.warn(`Could not save the agent conversation: ${String(err)}`);
    }
  }

  private postConversations(): void {
    void this.view?.webview.postMessage({
      type: "conversations",
      activeId: this.activeConversationId,
      list: this.conversations.map((c) => ({
        id: c.id,
        title: c.title,
        updatedAt: c.updatedAt,
      })),
    });
  }

  private postState(): void {
    void this.view?.webview.postMessage({ type: "state", state: this.controller.state });
  }

  private async handleUndoFile(turnId: string, relPath: string): Promise<void> {
    if (!this.services.security || !this.services.editHistory || this.controller.state.running) {
      return;
    }
    try {
      const target = (await this.services.security.resolvePath(relPath)).displayPath;
      const batch = this.services.editHistory.popLatestBatch(target);
      if (batch.length === 0) {
        vscode.window.showInformationMessage(`No edit history found for ${target}.`);
        return;
      }
      const { revertEditBatch } = await import("../../workspace/undoExecutor.js");
      try {
        const { inverseSnapshots } = await revertEditBatch(this.services.security, batch);
        if (inverseSnapshots.length > 0) {
          this.services.editHistory.pushRedoBatch([...inverseSnapshots].reverse());
        }
        this.controller.markFileKept(turnId, relPath);
        await this.save();
        this.postState();
      } catch (err) {
        this.services.editHistory.restoreUndoBatch([...batch].reverse());
        vscode.window.showErrorMessage(
          `Undo failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } catch {
      // ignore invalid path
    }
  }

  private async handleRestoreCheckpoint(targetId?: string): Promise<void> {
    const id = targetId ?? this.controller.state.checkpointId;
    // A run overwrites history when it ends, which would drop the "restored" note.
    if (!id || !this.services.workspace || this.controller.state.running) {
      return;
    }
    const confirm = await vscode.window.showWarningMessage(
      `Restore workspace to checkpoint ${id}?`,
      { modal: true },
      "Restore",
    );
    if (confirm !== "Restore" || this.controller.state.running) {
      return;
    }
    const { restoreCheckpoint } = await import("../../git/checkpoint.js");
    await restoreCheckpoint(this.services.workspace.primary.root, id);
    const last = this.controller.history.at(-1);
    if (last) {
      last.content += `\n[The user then restored the workspace to checkpoint ${id}. Re-read files before editing.]`;
    }
    vscode.window.showInformationMessage(`Restored checkpoint ${id}.`);
  }

  private async handleUserPrompt(task: string): Promise<void> {
    if (this.controller.state.running) {
      return;
    }
    if (!this.services.workspace) {
      this.controller.failRun("Open a workspace folder first.");
      this.postState();
      return;
    }

    // Marked running before any await, so a second send cannot start another run.
    const signal = this.controller.startRun(task);
    this.postState();

    let bridge: McpToolBridge | undefined;
    try {
      const cfg = vscode.workspace.getConfiguration("ideconnect");
      const providerId = cfg.get<AgentProviderId>("agent.provider", "gemini");
      const model = cfg.get<string>("agent.model", "");
      const baseUrl = cfg.get<string>("agent.baseUrl", "");
      const maxIterations = cfg.get<number>("agent.maxIterations", 40);
      // A size you set wins; otherwise it follows the model (Kimi's default is much smaller).
      const contextWindowTokens = contextWindowFor({
        model: model || DEFAULT_MODELS[providerId],
        baseUrl,
        explicit: explicitSetting<number>(cfg, "agent.contextWindow"),
      });
      const maxOutputTokens = cfg.get<number>("agent.maxOutputTokens", 0) || undefined;
      const tokenBudget = cfg.get<number>("agent.tokenBudget", 500_000);
      const toolProfile = cfg.get<"lite" | "core" | "full">("toolProfile", "core");

      const [
        { AGENT_SECRET_KEYS, createAgentProvider },
        { createCheckpoint },
        { PermissionManager },
        { McpToolBridge },
        { buildAgentSystemPrompt, loadProjectInstructions },
        { runAgent },
      ] = await Promise.all([
        import("../createProvider.js"),
        import("../../git/checkpoint.js"),
        import("../../security/permissionManager.js"),
        import("../toolBridge.js"),
        import("../systemPrompt.js"),
        import("../agentLoop.js"),
      ]);

      const apiKey = (await this.context.secrets.get(AGENT_SECRET_KEYS[providerId])) ?? "";
      if (!apiKey && providerId !== "openai-compatible") {
        this.controller.failRun(
          `No API key set for ${providerId}. Run "IDEConnect: Set Agent API Key".`,
        );
        this.postState();
        return;
      }

      const mode = this.controller.state.planMode ? "plan" : "act";
      if (mode === "act") {
        try {
          const ckpt = await createCheckpoint(this.services.workspace.primary.root, "agent-run");
          this.controller.setActiveCheckpoint(ckpt.id);
          this.postState();
        } catch {
          // non-git workspace or no commits yet
        }
      }

      const permissions = new PermissionManager(
        this.log,
        () => "IDEConnect Agent",
        this.services.toolPermissions,
        this.services.sessionApprovals,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        (req) => {
          const promise = this.controller.requestApproval(req);
          this.postState();
          return promise;
        },
      );
      bridge = new McpToolBridge(
        {
          services: this.services,
          workspace: this.services.workspace,
          log: this.log,
          permissions,
        },
        toolProfile,
      );

      const [instructions, gitBranch, gitStatus, repoFiles, projectCtx] = await Promise.all([
        loadProjectInstructions(this.services.security),
        this.services.git?.branch().catch(() => undefined),
        this.services.git?.status().catch(() => undefined),
        globWorkspaceFiles(this.services.workspace.primary, "**/*", {
          maxResults: 60,
          allowSensitive: false,
        }).catch(() => undefined),
        this.services.context?.getContext().catch(() => undefined),
      ]);
      const repoMap = repoFiles?.files.join("\n").slice(0, 4000);
      const projectContextSummary = projectCtx
        ? [
            projectCtx.currentObjective ? `Objective: ${projectCtx.currentObjective}` : "",
            projectCtx.activeTask ? `Active task: ${projectCtx.activeTask}` : "",
            projectCtx.todos.length ? `Todos: ${projectCtx.todos.join("; ")}` : "",
          ]
            .filter(Boolean)
            .join("\n")
            .slice(0, 2000)
        : undefined;
      const systemPrompt = buildAgentSystemPrompt({
        projectInstructions:
          instructions && instructions.text + (instructions.truncated ? "\n...(truncated)" : ""),
        gitBranch,
        gitStatus,
        repoMap,
        projectContextSummary,
        mode,
      });

      const provider = createAgentProvider({
        provider: providerId,
        apiKey,
        model: model || undefined,
        baseUrl: baseUrl || undefined,
        maxOutputTokens,
      });

      const resolvedTask = this.services.security
        ? await resolveAtMentions(task, this.services.security)
        : task;

      await runAgent({
        provider,
        tools: bridge,
        task: resolvedTask,
        systemPrompt,
        mode,
        signal,
        history: this.controller.history,
        askUser: (req) => {
          const promise = this.controller.askUser(req.question, req.options);
          this.postState();
          return promise;
        },
        drainQueuedMessages: () => {
          const drained = this.controller.drainQueuedMessages();
          if (drained.length > 0) {
            this.postState();
          }
          return drained;
        },
        limits: { maxIterations, contextWindowTokens, maxOutputTokens, tokenBudget },
        onEvent: (ev) => {
          this.controller.applyEvent(ev);
          this.postState();
        },
      });
    } catch (err) {
      if (!signal.aborted) {
        this.controller.failRun(err instanceof Error ? err.message : String(err));
      }
    } finally {
      await bridge?.close();
      this.controller.endRun();
      await this.save();
      this.postState();
    }
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString("hex");
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 8px; margin: 0; display: flex; flex-direction: column; height: 100vh; box-sizing: border-box; }
    .bar { display: flex; justify-content: space-between; align-items: center; font-size: 11px; padding-bottom: 6px; border-bottom: 1px solid var(--vscode-panel-border); gap: 6px; }
    .messages { flex: 1; overflow-y: auto; padding: 8px 0; display: flex; flex-direction: column; gap: 8px; }
    .turn { padding: 8px; border-radius: 6px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); font-size: 12px; overflow-wrap: break-word; }
    .turn.user { border-left: 3px solid var(--vscode-button-background); white-space: pre-wrap; }
    .turn h1, .turn h2, .turn h3 { margin: 6px 0 4px; font-size: 13px; }
    .turn p { margin: 4px 0; }
    .turn ul, .turn ol { margin: 4px 0; padding-left: 18px; }
    .turn pre { background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.12)); padding: 6px; border-radius: 4px; overflow-x: auto; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
    .turn code { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
    .md-link { text-decoration: underline; opacity: 0.9; }
    details.tool { margin-top: 6px; font-size: 11px; opacity: 0.9; }
    button.tool-file { background: none; color: var(--vscode-textLink-foreground); padding: 0; font-size: 11px; text-decoration: underline; margin-left: 6px; }
    .banner { padding: 6px 8px; margin: 4px 0; border-radius: 4px; background: var(--vscode-inputValidation-warningBackground); font-size: 11px; }
    .err { padding: 6px 8px; margin: 4px 0; border-radius: 4px; background: var(--vscode-inputValidation-errorBackground); font-size: 11px; }
    .composer { position: relative; display: flex; flex-direction: column; gap: 6px; padding-top: 6px; border-top: 1px solid var(--vscode-panel-border); }
    .composer-row { display: flex; gap: 6px; }
    .composer-opts { display: flex; align-items: center; justify-content: space-between; font-size: 11px; gap: 6px; flex-wrap: wrap; }
    .model-row { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    select, input[type="text"] { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 2px 4px; font-size: 11px; border-radius: 3px; }
    .at-popup { position: absolute; bottom: 100%; left: 0; right: 0; max-height: 140px; overflow-y: auto; background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); border: 1px solid var(--vscode-panel-border); border-radius: 4px; z-index: 10; }
    .at-item { display: block; width: 100%; text-align: left; background: none; color: var(--vscode-foreground); padding: 4px 8px; font-size: 11px; border-radius: 0; }
    .at-item[aria-selected="true"], .at-item:hover { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
    .plan-actions { display: flex; gap: 6px; padding: 6px 0; }
    .card { padding: 8px; margin: 4px 0; border-radius: 6px; border: 1px solid var(--vscode-panel-border); background: var(--vscode-editor-background); font-size: 12px; }
    .card-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .todo-card ul { margin: 4px 0 0; padding-left: 18px; font-size: 11px; }
    .changed-files { margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--vscode-panel-border); font-size: 11px; }
    .changed-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 3px; }
    .changed-row-btns { display: flex; gap: 4px; }
    .changed-row-btns button { padding: 2px 6px; font-size: 10px; }
    .queued-box { margin: 4px 0; padding: 6px 8px; border-radius: 4px; border: 1px solid var(--vscode-panel-border); font-size: 11px; }
    .queued-item { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-top: 3px; }
    textarea { flex: 1; resize: none; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 6px; font-family: inherit; }
    button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 10px; cursor: pointer; border-radius: 3px; }
    button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 1px; }
    button:disabled { opacity: 0.5; cursor: default; }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  </style>
</head>
<body>
  <div class="bar">
    <div style="display:flex;align-items:center;gap:4px;min-width:0;">
      <select id="convSel" aria-label="Conversations" style="max-width:130px;"></select>
      <button id="renameConvBtn" class="secondary" aria-label="Rename conversation" style="padding:2px 6px;font-size:10px;">Rename</button>
      <button id="delConvBtn" class="secondary" aria-label="Delete conversation" style="padding:2px 6px;font-size:10px;">Del</button>
    </div>
    <span id="tokens">Tokens: 0 in / 0 out</span>
    <div style="display:flex;gap:4px;">
      <button id="ckptBtn" class="secondary" aria-label="Restore checkpoint" style="display:none;">Restore Checkpoint</button>
      <button id="newBtn" class="secondary" aria-label="Start new chat">New chat</button>
      <button id="keyBtn" class="secondary" aria-label="Set API key">API Key</button>
      <button id="stopBtn" class="secondary" aria-label="Stop agent run" style="display:none;">Stop</button>
    </div>
  </div>
  <div id="rateLimit" class="banner" style="display:none;"></div>
  <div id="errorBox" class="err" style="display:none;"></div>
  <div id="todoCard" class="card todo-card" style="display:none;"></div>
  <div id="messages" class="messages"></div>
  <div id="questionCard" class="card" style="display:none;"></div>
  <div id="approvalCard" class="card" style="display:none;"></div>
  <div id="planActions" class="plan-actions" style="display:none;">
    <button id="approveBtn">Approve and run</button>
    <button id="reviseBtn" class="secondary">Revise</button>
  </div>
  <div id="queuedBox" class="queued-box" style="display:none;"></div>
  <div class="composer">
    <div id="atPopup" class="at-popup" role="listbox" aria-label="File mentions" style="display:none;"></div>
    <div class="composer-opts">
      <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
        <input type="checkbox" id="planChk" /> Plan first
      </label>
      <div class="model-row">
        <select id="providerSel" aria-label="Agent provider">
          <option value="gemini">gemini</option>
          <option value="claude">claude</option>
          <option value="openai-compatible">openai-compatible</option>
          <option value="kimi">kimi</option>
        </select>
        <select id="modelSel" aria-label="Agent model"></select>
        <input id="customModelInput" type="text" aria-label="Custom model name" placeholder="Model ID" style="display:none;width:110px;" />
      </div>
    </div>
    <div class="composer-row">
      <textarea id="input" rows="2" aria-label="Message to the agent" placeholder="Ask IDEConnect Agent... (@ to mention files)"></textarea>
      <button id="sendBtn" aria-label="Send message">Send</button>
    </div>
  </div>
  <script nonce="${nonce}">
    function __name(f) { return f; }
    const renderMarkdown = ${renderMarkdown.toString()};
    const MODEL_PRESETS = ${JSON.stringify(MODEL_PRESETS)};
    const vscode = acquireVsCodeApi();
    const msgsEl = document.getElementById('messages');
    const tokensEl = document.getElementById('tokens');
    const rateEl = document.getElementById('rateLimit');
    const errEl = document.getElementById('errorBox');
    const stopBtn = document.getElementById('stopBtn');
    const ckptBtn = document.getElementById('ckptBtn');
    const inputEl = document.getElementById('input');
    const sendBtn = document.getElementById('sendBtn');
    const newBtn = document.getElementById('newBtn');
    const convSel = document.getElementById('convSel');
    const renameConvBtn = document.getElementById('renameConvBtn');
    const delConvBtn = document.getElementById('delConvBtn');
    const planChk = document.getElementById('planChk');
    const planActions = document.getElementById('planActions');
    const todoCard = document.getElementById('todoCard');
    const questionCard = document.getElementById('questionCard');
    const approvalCard = document.getElementById('approvalCard');
    const queuedBox = document.getElementById('queuedBox');
    const approveBtn = document.getElementById('approveBtn');
    const reviseBtn = document.getElementById('reviseBtn');
    const providerSel = document.getElementById('providerSel');
    const modelSel = document.getElementById('modelSel');
    const customModelInput = document.getElementById('customModelInput');
    const atPopup = document.getElementById('atPopup');
    let running = false;
    let atFiles = [];
    let atActive = 0;

    function populateModels(provider, currentModel) {
      const list = MODEL_PRESETS[provider] || [];
      modelSel.textContent = '';
      for (const m of list) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        modelSel.appendChild(opt);
      }
      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'custom\u2026';
      modelSel.appendChild(customOpt);
      if (currentModel && list.indexOf(currentModel) >= 0) {
        modelSel.value = currentModel;
        customModelInput.style.display = 'none';
      } else if (currentModel) {
        modelSel.value = '__custom__';
        customModelInput.value = currentModel;
        customModelInput.style.display = 'inline-block';
      } else {
        modelSel.value = list[0] || '__custom__';
        customModelInput.style.display = modelSel.value === '__custom__' ? 'inline-block' : 'none';
      }
    }

    function sendModelChange() {
      const p = providerSel.value;
      const m = modelSel.value === '__custom__' ? customModelInput.value.trim() : modelSel.value;
      vscode.postMessage({ type: 'setModel', provider: p, model: m });
    }

    providerSel.addEventListener('change', () => {
      populateModels(providerSel.value, '');
      sendModelChange();
    });
    modelSel.addEventListener('change', () => {
      if (modelSel.value === '__custom__') {
        customModelInput.style.display = 'inline-block';
        customModelInput.focus();
      } else {
        customModelInput.style.display = 'none';
        sendModelChange();
      }
    });
    customModelInput.addEventListener('change', sendModelChange);

    function closeAtPopup() {
      atFiles = [];
      atPopup.style.display = 'none';
      atPopup.textContent = '';
    }

    function insertAtFile(file) {
      const val = inputEl.value;
      const pos = inputEl.selectionStart || val.length;
      const before = val.slice(0, pos);
      const after = val.slice(pos);
      const replaced = before.replace(/@([^\s@]*)$/, '@' + file + ' ');
      inputEl.value = replaced + after;
      closeAtPopup();
      inputEl.focus();
    }

    function renderAtPopup() {
      atPopup.textContent = '';
      if (!atFiles.length) {
        atPopup.style.display = 'none';
        return;
      }
      atPopup.style.display = 'block';
      for (let i = 0; i < atFiles.length; i++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'at-item';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', i === atActive ? 'true' : 'false');
        btn.textContent = atFiles[i];
        btn.addEventListener('click', () => insertAtFile(atFiles[i]));
        atPopup.appendChild(btn);
      }
    }

    inputEl.addEventListener('input', () => {
      const pos = inputEl.selectionStart || inputEl.value.length;
      const before = inputEl.value.slice(0, pos);
      const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
      if (m) {
        vscode.postMessage({ type: 'fileSearch', query: m[1] });
      } else {
        closeAtPopup();
      }
    });

    inputEl.addEventListener('keydown', (e) => {
      if (atPopup.style.display === 'block' && atFiles.length) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          atActive = (atActive + 1) % atFiles.length;
          renderAtPopup();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          atActive = (atActive - 1 + atFiles.length) % atFiles.length;
          renderAtPopup();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          insertAtFile(atFiles[atActive]);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAtPopup();
          return;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendBtn.click();
      }
    });

    sendBtn.addEventListener('click', () => {
      const text = inputEl.value.trim();
      if (!text) return;
      inputEl.value = '';
      closeAtPopup();
      vscode.postMessage({ type: 'send', text: text });
    });
    newBtn.addEventListener('click', () => vscode.postMessage({ type: 'newChat' }));
    convSel.addEventListener('change', () => {
      if (convSel.value) vscode.postMessage({ type: 'selectConversation', id: convSel.value });
    });
    renameConvBtn.addEventListener('click', () => {
      if (convSel.value) vscode.postMessage({ type: 'renameConversation', id: convSel.value });
    });
    delConvBtn.addEventListener('click', () => {
      if (convSel.value) vscode.postMessage({ type: 'deleteConversation', id: convSel.value });
    });
    stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
    ckptBtn.addEventListener('click', () => vscode.postMessage({ type: 'restoreCheckpoint' }));
    document.getElementById('keyBtn').addEventListener('click', () => vscode.postMessage({ type: 'setKey' }));
    planChk.addEventListener('change', () => vscode.postMessage({ type: 'setPlanMode', enabled: planChk.checked }));
    approveBtn.addEventListener('click', () => vscode.postMessage({ type: 'approvePlan' }));
    reviseBtn.addEventListener('click', () => { inputEl.focus(); });

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (!data) return;
      if (data.type === 'fileSearchResults') {
        atFiles = Array.isArray(data.files) ? data.files : [];
        atActive = 0;
        renderAtPopup();
        return;
      }
      if (data.type === 'config') {
        providerSel.value = data.provider || 'gemini';
        populateModels(providerSel.value, data.model || '');
        return;
      }
      if (data.type === 'conversations') {
        convSel.textContent = '';
        const list = Array.isArray(data.list) ? data.list : [];
        if (!list.length) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = 'New chat';
          convSel.appendChild(opt);
        } else {
          for (const c of list) {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.title + ' (' + new Date(c.updatedAt).toLocaleDateString() + ')';
            convSel.appendChild(opt);
          }
          if (data.activeId) convSel.value = data.activeId;
        }
        return;
      }
      if (data.type !== 'state') return;
      const s = data.state;
      running = s.running;
      sendBtn.textContent = running ? 'Queue' : 'Send';
      newBtn.disabled = running;
      convSel.disabled = running;
      renameConvBtn.disabled = running;
      delConvBtn.disabled = running;
      planChk.disabled = running;
      providerSel.disabled = running;
      modelSel.disabled = running;
      customModelInput.disabled = running;
      planChk.checked = !!s.planMode;
      planActions.style.display = s.awaitingPlanApproval && !running ? 'flex' : 'none';
      const ctxText = s.contextTokens && s.contextWindowTokens
        ? ' · Ctx: ' + Math.round(s.contextTokens / 1000) + 'k/' + Math.round(s.contextWindowTokens / 1000) + 'k'
        : '';
      tokensEl.textContent = 'Tokens: ' + s.totalUsage.inputTokens + ' in / ' + s.totalUsage.outputTokens + ' out' + ctxText;
      stopBtn.style.display = s.running ? 'inline-block' : 'none';
      ckptBtn.style.display = s.checkpointId ? 'inline-block' : 'none';
      ckptBtn.disabled = running;
      rateEl.style.display = s.rateLimitMessage ? 'block' : 'none';
      rateEl.textContent = s.rateLimitMessage || '';
      errEl.style.display = s.error ? 'block' : 'none';
      errEl.textContent = s.error || '';

      todoCard.textContent = '';
      if (Array.isArray(s.todos) && s.todos.length) {
        todoCard.style.display = 'block';
        const title = document.createElement('strong');
        title.textContent = 'Checklist';
        todoCard.appendChild(title);
        const ul = document.createElement('ul');
        for (const item of s.todos) {
          const li = document.createElement('li');
          li.textContent = item;
          ul.appendChild(li);
        }
        todoCard.appendChild(ul);
      } else {
        todoCard.style.display = 'none';
      }

      questionCard.textContent = '';
      if (s.pendingQuestion) {
        questionCard.style.display = 'block';
        const qTitle = document.createElement('div');
        qTitle.textContent = s.pendingQuestion.question;
        questionCard.appendChild(qTitle);
        const qRow = document.createElement('div');
        qRow.className = 'card-actions';
        for (const opt of s.pendingQuestion.options || []) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = opt;
          btn.addEventListener('click', () => vscode.postMessage({ type: 'answerQuestion', id: s.pendingQuestion.id, answer: opt }));
          qRow.appendChild(btn);
        }
        const free = document.createElement('input');
        free.type = 'text';
        free.placeholder = 'Or type an answer...';
        free.setAttribute('aria-label', 'Custom answer');
        const sendAns = document.createElement('button');
        sendAns.type = 'button';
        sendAns.className = 'secondary';
        sendAns.textContent = 'Reply';
        sendAns.addEventListener('click', () => vscode.postMessage({ type: 'answerQuestion', id: s.pendingQuestion.id, answer: free.value.trim() || 'ok' }));
        qRow.appendChild(free);
        qRow.appendChild(sendAns);
        questionCard.appendChild(qRow);
      } else {
        questionCard.style.display = 'none';
      }

      approvalCard.textContent = '';
      if (s.pendingApproval) {
        approvalCard.style.display = 'block';
        const aMsg = document.createElement('div');
        aMsg.style.whiteSpace = 'pre-wrap';
        aMsg.textContent = s.pendingApproval.message;
        approvalCard.appendChild(aMsg);
        const aRow = document.createElement('div');
        aRow.className = 'card-actions';
        for (const item of s.pendingApproval.items || []) {
          const btn = document.createElement('button');
          btn.type = 'button';
          if (/deny|cancel/i.test(item)) btn.className = 'secondary';
          btn.textContent = item;
          btn.addEventListener('click', () => vscode.postMessage({ type: 'resolveApproval', id: s.pendingApproval.id, choice: item }));
          aRow.appendChild(btn);
        }
        approvalCard.appendChild(aRow);
      } else {
        approvalCard.style.display = 'none';
      }

      queuedBox.textContent = '';
      if (Array.isArray(s.queuedMessages) && s.queuedMessages.length) {
        queuedBox.style.display = 'block';
        const qHead = document.createElement('strong');
        qHead.textContent = 'Queued (' + s.queuedMessages.length + ')';
        queuedBox.appendChild(qHead);
        for (const qm of s.queuedMessages) {
          const qRow = document.createElement('div');
          qRow.className = 'queued-item';
          const qText = document.createElement('span');
          qText.textContent = qm.text;
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'secondary';
          rmBtn.style.padding = '2px 6px';
          rmBtn.style.fontSize = '10px';
          rmBtn.setAttribute('aria-label', 'Remove queued message');
          rmBtn.textContent = 'Remove';
          rmBtn.addEventListener('click', () => vscode.postMessage({ type: 'removeQueuedMessage', id: qm.id }));
          qRow.appendChild(qText);
          qRow.appendChild(rmBtn);
          queuedBox.appendChild(qRow);
        }
      } else {
        queuedBox.style.display = 'none';
      }

      msgsEl.textContent = '';
      for (const t of s.turns) {
        const div = document.createElement('div');
        div.className = 'turn ' + t.role;
        const pending = s.running && t.role === 'assistant' && t === s.turns[s.turns.length - 1];
        if (t.role === 'assistant') {
          const body = document.createElement('div');
          if (t.text) {
            renderMarkdown(body, t.text, document);
          } else if (pending) {
            body.textContent = '...';
          }
          div.appendChild(body);
        } else {
          div.textContent = t.text || '';
        }
        for (const tc of t.toolCalls) {
          const det = document.createElement('details');
          det.className = 'tool';
          const sum = document.createElement('summary');
          sum.textContent = tc.name + (tc.durationMs !== undefined ? ' (' + tc.durationMs + 'ms)' : ' (running...)');
          if (tc.filePath) {
            const fileBtn = document.createElement('button');
            fileBtn.type = 'button';
            fileBtn.className = 'tool-file';
            fileBtn.textContent = tc.filePath;
            fileBtn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              vscode.postMessage({ type: 'openToolFile', toolName: tc.name, path: tc.filePath });
            });
            sum.appendChild(fileBtn);
          }
          det.appendChild(sum);
          const pre = document.createElement('div');
          pre.textContent = 'Args: ' + tc.argsSummary + (tc.resultSummary ? '\\nResult: ' + tc.resultSummary : '');
          det.appendChild(pre);
          div.appendChild(det);
        }
        if (!s.running && t.role === 'assistant' && Array.isArray(t.changedFiles) && t.changedFiles.length) {
          const cfBox = document.createElement('div');
          cfBox.className = 'changed-files';
          const cfTitle = document.createElement('strong');
          cfTitle.textContent = 'Changed files';
          cfBox.appendChild(cfTitle);
          for (const fp of t.changedFiles) {
            const row = document.createElement('div');
            row.className = 'changed-row';
            const nameSpan = document.createElement('span');
            nameSpan.textContent = fp;
            row.appendChild(nameSpan);
            const btns = document.createElement('div');
            btns.className = 'changed-row-btns';
            const diffBtn = document.createElement('button');
            diffBtn.type = 'button';
            diffBtn.className = 'secondary';
            diffBtn.textContent = 'Open diff';
            diffBtn.addEventListener('click', () => vscode.postMessage({ type: 'openDiff', path: fp }));
            const keepBtn = document.createElement('button');
            keepBtn.type = 'button';
            keepBtn.className = 'secondary';
            keepBtn.textContent = 'Keep';
            keepBtn.addEventListener('click', () => vscode.postMessage({ type: 'keepFile', turnId: t.id, path: fp }));
            const undoBtn = document.createElement('button');
            undoBtn.type = 'button';
            undoBtn.className = 'secondary';
            undoBtn.textContent = 'Undo';
            undoBtn.addEventListener('click', () => vscode.postMessage({ type: 'undoFile', turnId: t.id, path: fp }));
            btns.appendChild(diffBtn);
            btns.appendChild(keepBtn);
            btns.appendChild(undoBtn);
            row.appendChild(btns);
            cfBox.appendChild(row);
          }
          if (t.checkpointId) {
            const rBtn = document.createElement('button');
            rBtn.type = 'button';
            rBtn.className = 'secondary';
            rBtn.style.marginTop = '4px';
            rBtn.style.padding = '2px 6px';
            rBtn.style.fontSize = '10px';
            rBtn.textContent = 'Restore message checkpoint';
            rBtn.addEventListener('click', () => vscode.postMessage({ type: 'restoreTurnCheckpoint', checkpointId: t.checkpointId }));
            cfBox.appendChild(rBtn);
          }
          div.appendChild(cfBox);
        }
        msgsEl.appendChild(div);
      }
      msgsEl.scrollTop = msgsEl.scrollHeight;
    });
  </script>
</body>
</html>`;
  }
}
