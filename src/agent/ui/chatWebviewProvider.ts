import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { AppServices } from "../../core/appServices.js";
import type { Logger } from "../../logger.js";
import type { McpToolBridge } from "../toolBridge.js";
import type { AgentProviderId } from "../createProvider.js";
import {
  CONVERSATION_STATE_KEY,
  PLAN_MODE_STATE_KEY,
  parseSnapshot,
} from "../conversationStore.js";
import { globWorkspaceFiles } from "../../workspace/glob.js";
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
      const saved = parseSnapshot(this.context.workspaceState.get(CONVERSATION_STATE_KEY));
      if (saved) {
        this.controller.restore(saved);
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
  }

  private async handleWebviewMessage(msg: Record<string, unknown>): Promise<void> {
    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "send" && typeof msg.text === "string" && msg.text.trim()) {
      await this.handleUserPrompt(msg.text.trim());
    } else if (type === "stop") {
      this.controller.cancelRun();
      this.postState();
    } else if (type === "newChat") {
      this.controller.reset();
      await this.save();
      this.postState();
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
      await this.context.workspaceState.update(
        CONVERSATION_STATE_KEY,
        empty ? undefined : this.controller.snapshot(),
      );
    } catch (err) {
      this.log.warn(`Could not save the agent conversation: ${String(err)}`);
    }
  }

  private postState(): void {
    void this.view?.webview.postMessage({ type: "state", state: this.controller.state });
  }

  private async handleRestoreCheckpoint(): Promise<void> {
    const id = this.controller.state.checkpointId;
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
      const contextWindowTokens = cfg.get<number>("agent.contextWindow", 128_000);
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
          this.controller.state.checkpointId = ckpt.id;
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

      const [instructions, gitBranch, gitStatus] = await Promise.all([
        loadProjectInstructions(this.services.security),
        this.services.git?.branch().catch(() => undefined),
        this.services.git?.status().catch(() => undefined),
      ]);
      const systemPrompt = buildAgentSystemPrompt({
        projectInstructions:
          instructions && instructions.text + (instructions.truncated ? "\n...(truncated)" : ""),
        gitBranch,
        gitStatus,
        mode,
      });

      const provider = createAgentProvider({
        provider: providerId,
        apiKey,
        model: model || undefined,
        baseUrl: baseUrl || undefined,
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
        limits: { maxIterations, contextWindowTokens },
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
    textarea { flex: 1; resize: none; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 6px; font-family: inherit; }
    button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 10px; cursor: pointer; border-radius: 3px; }
    button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 1px; }
    button:disabled { opacity: 0.5; cursor: default; }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  </style>
</head>
<body>
  <div class="bar">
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
  <div id="messages" class="messages"></div>
  <div id="planActions" class="plan-actions" style="display:none;">
    <button id="approveBtn">Approve and run</button>
    <button id="reviseBtn" class="secondary">Revise</button>
  </div>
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
    const MODEL_PRESETS = {
      gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
      claude: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'],
      'openai-compatible': ['gpt-4o-mini', 'gpt-4o', 'llama3.2'],
      kimi: ['moonshot-v1-8k', 'moonshot-v1-32k']
    };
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
    const planChk = document.getElementById('planChk');
    const planActions = document.getElementById('planActions');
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
      if (!text || running) return;
      inputEl.value = '';
      closeAtPopup();
      sendBtn.disabled = true;
      vscode.postMessage({ type: 'send', text: text });
    });
    newBtn.addEventListener('click', () => vscode.postMessage({ type: 'newChat' }));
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
      if (data.type !== 'state') return;
      const s = data.state;
      running = s.running;
      sendBtn.disabled = running;
      newBtn.disabled = running;
      planChk.disabled = running;
      providerSel.disabled = running;
      modelSel.disabled = running;
      customModelInput.disabled = running;
      planChk.checked = !!s.planMode;
      planActions.style.display = s.awaitingPlanApproval && !running ? 'flex' : 'none';
      tokensEl.textContent = 'Tokens: ' + s.totalUsage.inputTokens + ' in / ' + s.totalUsage.outputTokens + ' out';
      stopBtn.style.display = s.running ? 'inline-block' : 'none';
      ckptBtn.style.display = s.checkpointId ? 'inline-block' : 'none';
      ckptBtn.disabled = running;
      rateEl.style.display = s.rateLimitMessage ? 'block' : 'none';
      rateEl.textContent = s.rateLimitMessage || '';
      errEl.style.display = s.error ? 'block' : 'none';
      errEl.textContent = s.error || '';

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
        msgsEl.appendChild(div);
      }
      msgsEl.scrollTop = msgsEl.scrollHeight;
    });
  </script>
</body>
</html>`;
  }
}
