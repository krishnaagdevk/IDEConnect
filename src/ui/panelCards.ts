// Pure HTML renderers for the sidebar's task, "connected chats", "URL changed" and "health" cards.
// No vscode import so they can be unit tested.
import type { ProjectContext } from "../context/projectContext.js";

export interface PanelSession {
  clientName?: string;
  tokenName?: string;
  lastActivityAt: number;
  /** Set once the chat has called a tool; rows without it have no Pause/Stop. */
  chatId?: string;
  paused?: boolean;
  lastTool?: string;
  running?: { tool: string; startedAt: number };
  waiting?: boolean;
}

export interface TaskView {
  mcpRunning: boolean;
  contextEnabled: boolean;
  /** Undefined when the context could not be read. */
  context?: ProjectContext;
  now: number;
}

export interface PanelActivity {
  tool: string;
  client: string;
  status: string;
  durationMs: number;
  path?: string;
}

export interface PanelHealth {
  mcpRunning: boolean;
  connectionMode?: "public" | "local";
  publicProvider?: string;
  publicUrl?: string;
  toolCounts: { lite: number; core: number; full: number };
  lastError?: string;
  turboOn: boolean;
  sessionCount: number;
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatAgo(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

const CARD =
  "border:1px solid var(--vscode-widget-border, rgba(128,128,128,.35));border-radius:6px;padding:8px 10px;margin:8px 0;";

export function renderUrlChangedBadge(changed: boolean): string {
  if (!changed) {
    return "";
  }
  return `<div role="alert" style="${CARD}border-color:var(--vscode-errorForeground,#f14c4c);">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
      <strong style="color:var(--vscode-errorForeground,#f14c4c);">● Public URL changed</strong>
      <button class="icon-btn" data-action="dismissUrlChanged" title="Dismiss" aria-label="Dismiss URL changed notice">×</button>
    </div>
    <p class="helper-text" style="margin:4px 0 6px 0;">Every connected chat still uses the old address and will fail. Copy the new URL and update each chat. A ngrok static domain keeps it stable.</p>
    <button class="primary" style="width:auto;padding:4px 10px;font-size:11px;" data-action="copyEndpoint">Copy new URL</button>
  </div>`;
}

const SMALL_BTN = "width:auto;padding:3px 8px;font-size:11px;";
const LIST = "list-style:none;margin:6px 0 0 0;padding:0;display:flex;flex-direction:column;";

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function checkStatus(ctx: ProjectContext): "not run" | "failed" | "passed" | "stale" {
  const check = ctx.lastCheck;
  if (!check) return "not run";
  if (!check.success) return "failed";
  const latestEdit = ctx.recentFiles?.[0]?.timestamp;
  return latestEdit && Date.parse(check.timestamp) < Date.parse(latestEdit) ? "stale" : "passed";
}

const CHECK_WORDS = {
  "not run": "Not run",
  failed: "Failed",
  passed: "Passed",
  stale: "Passed, but files changed since",
};

function taskBody(view: TaskView): string {
  const note = (text: string) => `<p class="helper-text" style="margin:6px 0 0 0;">${text}</p>`;
  if (!view.mcpRunning) return note("Start IDEConnect to see what your chats are doing.");
  if (!view.contextEnabled) {
    return note("Project context is turned off in settings, so there is no goal or checklist.");
  }
  const ctx = view.context;
  if (!ctx) {
    return note("Could not read the project context. Use Edit Context or restart IDEConnect.");
  }
  const goalEntry = [...ctx.history].reverse().find((h) => h.field === "currentObjective");
  const goalAt = goalEntry ? Date.parse(goalEntry.timestamp) : undefined;
  const parts: string[] = [];
  if (ctx.currentObjective) {
    if (goalEntry && goalAt !== undefined) {
      parts.push(
        note(
          `Set by ${esc(goalEntry.updatedBy ?? "a chat")}, ${esc(formatAgo(view.now - goalAt))}`,
        ),
      );
    }
    parts.push(
      `<p style="margin:4px 0 0 0;overflow-wrap:anywhere;"><strong>${esc(ctx.currentObjective)}</strong></p>`,
    );
  } else {
    parts.push(
      note("This chat has not shared a goal yet. Its tool calls still show below."),
      `<button class="secondary" style="${SMALL_BTN}margin-top:6px;" data-action="copyAgentInstructions" data-focus-key="instructions">Agent Instructions</button>`,
    );
  }
  if (ctx.activeTask) {
    const label =
      ctx.taskStatus === "done" ? "Finished" : ctx.taskStatus === "pending" ? "Next" : "Now";
    parts.push(
      `<p style="margin:4px 0 0 0;overflow-wrap:anywhere;">${label}: ${esc(ctx.activeTask)}</p>`,
    );
  }
  const items = [
    ...(ctx.completedTodos ?? []).map((t) => `<li>[x] Done: ${esc(t)}</li>`),
    ...ctx.todos.map((t) => `<li>[ ] To do: ${esc(t)}</li>`),
  ];
  if (items.length) {
    parts.push(`<ul style="${LIST}gap:2px;overflow-wrap:anywhere;">${items.join("")}</ul>`);
  }
  const status = checkStatus(ctx);
  const checkedAgo =
    ctx.lastCheck && status !== "stale"
      ? `, ${esc(formatAgo(view.now - Date.parse(ctx.lastCheck.timestamp)))}`
      : "";
  parts.push(`<p style="margin:6px 0 0 0;">Checks: ${CHECK_WORDS[status]}${checkedAgo}</p>`);
  if (status === "stale") {
    const checkMs = ctx.lastCheck ? Date.parse(ctx.lastCheck.timestamp) : 0;
    const unverifiedCount = new Set(
      (ctx.recentFiles ?? []).filter((f) => Date.parse(f.timestamp) > checkMs).map((f) => f.path),
    ).size;
    if (unverifiedCount > 0) {
      parts.push(
        note(
          `${unverifiedCount} file${unverifiedCount === 1 ? "" : "s"} changed since checks last passed.`,
        ),
      );
    }
  }

  const since = ctx.currentObjective && goalAt !== undefined ? goalAt : view.now - 3_600_000;
  const files = (ctx.recentFiles ?? []).filter((f) => Date.parse(f.timestamp) >= since);
  const names = files.slice(0, 2).map((f) => esc(baseName(f.path)));
  if (files.length > 2) names.push(`+${files.length - 2}`);
  parts.push(
    `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px;"><span>Files changed: ${files.length}${files.length ? ` (${names.join(", ")})` : ""}</span>${
      files.length
        ? `<button class="secondary" style="${SMALL_BTN}" data-action="reviewChanges" data-focus-key="review">Review changes</button>`
        : ""
    }</div>`,
  );
  return parts.join("");
}

export function renderTaskCard(view: TaskView): string {
  return `<section style="${CARD}" aria-labelledby="task-title"><h2 id="task-title" class="section-title" style="margin:0;">Current task</h2>${taskBody(view)}</section>`;
}

/** What the screen-reader status line says: goal, checklist, checks and pauses, never tool calls. */
export function liveAnnouncement(view: TaskView, sessions: PanelSession[]): string {
  const out: string[] = [];
  const ctx = view.mcpRunning && view.contextEnabled ? view.context : undefined;
  if (ctx) {
    if (ctx.currentObjective) out.push(`Goal: ${ctx.currentObjective.slice(0, 120)}.`);
    const done = ctx.completedTodos?.length ?? 0;
    const total = done + ctx.todos.length;
    if (total) out.push(`Checklist: ${done} of ${total} done.`);
    if (ctx.lastCheck) out.push(`Checks: ${CHECK_WORDS[checkStatus(ctx)]}.`);
  }
  const paused = sessions
    .filter((s) => s.paused)
    .map((s) => s.clientName?.trim() || "Unknown chat");
  out.push(paused.length ? `Paused: ${paused.join(", ")}.` : "No chats paused.");
  return out.join(" ");
}

export function renderLiveActivity(events: PanelActivity[]): string {
  const clear = events.length
    ? `<button class="secondary" style="${SMALL_BTN}" data-action="clearActivity" data-focus-key="clearActivity">Clear</button>`
    : "";
  const list = events.length
    ? `<ul class="guide-steps" style="margin:0;padding-left:16px;">${events
        .slice(0, 6)
        .map(
          (ev) =>
            `<li><code>${esc(ev.tool)}</code> · <strong>${esc(ev.status)}</strong> <span class="helper-text">(${esc(ev.client)}, ${ev.durationMs}ms${ev.path ? `, ${esc(ev.path)}` : ""})</span></li>`,
        )
        .join("")}</ul>`
    : `<p class="helper-text" style="margin:0;">No tool calls yet in this session.</p>`;
  return `<div class="header-row" style="margin-bottom:6px;"><div class="section-title" style="margin:0;">Live Activity (${events.length})</div>${clear}</div>${list}`;
}

function chatStatus(s: PanelSession, now: number): string {
  if (s.paused) return s.waiting ? "Paused, waiting for your approval" : "Paused";
  if (s.waiting) return "Waiting for your approval";
  if (s.running) {
    const secs = Math.max(0, Math.round((now - s.running.startedAt) / 1000));
    return `Running ${s.running.tool} (${secs}s)`;
  }
  const ago = formatAgo(now - s.lastActivityAt);
  return s.lastTool ? `${s.lastTool}, ${ago}` : ago;
}

const PAUSE_LIMIT =
  "It cannot stop the model thinking or replying. One entry per chat app and token.";

function chatButtons(s: PanelSession, name: string): string {
  if (!s.chatId) return "";
  const id = esc(s.chatId);
  const button = (action: string, key: string, label: string, title: string) =>
    `<button class="secondary" style="${SMALL_BTN}" data-action="${action}" data-client="${id}" data-focus-key="${key}:${id}" aria-label="${label} ${name}" title="${title} ${PAUSE_LIMIT}">${label}</button>`;
  return s.paused
    ? button("resumeChat", "pause", "Resume", "Let this chat call tools again.")
    : button("pauseChat", "pause", "Pause", "Refuse new tool calls from this chat.") +
        button(
          "stopChat",
          "stop",
          "Stop",
          "Pause, deny its waiting approvals and end its running processes. Files are not reverted.",
        );
}

export function renderConnectedClientsCard(sessions: PanelSession[], now: number): string {
  const rows = sessions.length
    ? sessions
        .slice()
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map((s) => {
          const name = esc(s.clientName?.trim() || "Unknown chat");
          return `<li style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 8px;"><span><strong>${name}</strong>${s.tokenName ? ` <span class="helper-text">· token ${esc(s.tokenName)}</span>` : ""}</span><span class="helper-text">${esc(chatStatus(s, now))}</span><span style="display:flex;gap:4px;">${chatButtons(s, name)}</span></li>`;
        })
        .join("")
    : `<li class="helper-text">No chat has called a tool in the last 10 minutes.</li>`;
  return `<section style="${CARD}" aria-labelledby="chats-title"><h2 id="chats-title" class="section-title" style="margin:0;">Connected chats (${sessions.length})</h2><ul style="${LIST}gap:4px;">${rows}</ul></section>`;
}

export function renderHealthCard(h: PanelHealth): string {
  const dot = (ok: boolean) =>
    `<span aria-hidden="true" style="color:${ok ? "var(--vscode-testing-iconPassed,#3fb950)" : "var(--vscode-errorForeground,#f14c4c)"};">●</span>`;
  const tunnel =
    h.connectionMode === "public"
      ? `${dot(true)} Public tunnel${h.publicProvider ? ` (${esc(h.publicProvider)})` : ""}`
      : `${dot(h.mcpRunning)} ${h.mcpRunning ? "Localhost only (no public tunnel)" : "Not running"}`;
  const items: string[] = [
    `<li>${dot(h.mcpRunning)} Server: ${h.mcpRunning ? "running" : "stopped"}</li>`,
    `<li>${tunnel}</li>`,
    `<li>Tools: lite ${h.toolCounts.lite} · core ${h.toolCounts.core} · full ${h.toolCounts.full}</li>`,
    `<li>Approvals: ${h.turboOn ? "Turbo ON (no prompts)" : "asks before risky actions"}</li>`,
    `<li>Chats seen recently: ${h.sessionCount}</li>`,
  ];
  if (h.lastError) {
    items.push(
      `<li>${dot(false)} Last error: <span class="mono">${esc(h.lastError.slice(0, 200))}</span></li>`,
    );
  }
  return `<details class="compact-details" style="${CARD}"><summary>Health</summary>
    <ul style="list-style:none;margin:6px 0 0 0;padding:0;display:flex;flex-direction:column;gap:3px;">${items.join("")}</ul>
  </details>`;
}

/** Shown when a Gemini chat is connected: its free tier gives each reply only a few tool calls. */
export function renderFreeTierTip(sessions: PanelSession[]): string {
  const hasGemini = sessions.some((s) =>
    /gemini|google/i.test(`${s.clientName ?? ""} ${s.tokenName ?? ""}`),
  );
  if (!hasGemini) {
    return "";
  }
  return `<div role="note" style="${CARD}">
    <strong>Tip for Gemini (free tier)</strong>
    <p class="helper-text" style="margin:4px 0 6px 0;">Gemini runs out of tool calls inside one reply and then says it "cannot access" your files. Ask for <strong>one small task per message</strong> (for example "scan src/mcp/tools.ts and list bugs") and start a <strong>new chat</strong> for each task. It should call <code>start_session</code> first and use <code>edit_file</code>, <code>apply_patch</code> or <code>create_file</code> to write.</p>
    <button class="secondary" style="width:auto;padding:4px 10px;font-size:11px;" data-action="copySetupPrompt">Copy starter prompt</button>
  </div>`;
}
