// Pure HTML renderers for the sidebar's "connected chats", "URL changed" and "health" cards.
// No vscode import so they can be unit tested.

export interface PanelSession {
  clientName?: string;
  tokenName?: string;
  lastActivityAt: number;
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
    <strong style="color:var(--vscode-errorForeground,#f14c4c);">● Public URL changed</strong>
    <p class="helper-text" style="margin:4px 0 6px 0;">Every connected chat still uses the old address and will fail. Copy the new URL and update each chat. A ngrok static domain keeps it stable.</p>
    <button class="primary" style="width:auto;padding:4px 10px;font-size:11px;" data-action="copyEndpoint">Copy new URL</button>
  </div>`;
}

export function renderConnectedClientsCard(sessions: PanelSession[], now: number): string {
  const rows = sessions.length
    ? sessions
        .slice()
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map(
          (s) =>
            `<li style="display:flex;justify-content:space-between;gap:8px;"><span><strong>${esc(
              s.clientName?.trim() || "Unknown chat",
            )}</strong>${s.tokenName ? ` <span class="helper-text">· token ${esc(s.tokenName)}</span>` : ""}</span><span class="helper-text">${esc(
              formatAgo(now - s.lastActivityAt),
            )}</span></li>`,
        )
        .join("")
    : `<li class="helper-text">No chat has called a tool in the last 10 minutes.</li>`;
  return `<div style="${CARD}" aria-label="Connected chats">
    <div class="section-title">Connected chats (${sessions.length})</div>
    <ul style="list-style:none;margin:6px 0 0 0;padding:0;display:flex;flex-direction:column;gap:4px;">${rows}</ul>
  </div>`;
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
    `<li>Approvals: ${h.turboOn ? "Turbo ON (no prompts)" : "ask before changes"}</li>`,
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
