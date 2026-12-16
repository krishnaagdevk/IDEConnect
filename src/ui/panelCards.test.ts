import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatAgo,
  renderFreeTierTip,
  renderConnectedClientsCard,
  renderHealthCard,
  renderUrlChangedBadge,
  renderTaskCard,
  renderLiveActivity,
  liveAnnouncement,
  type TaskView,
} from "./panelCards.js";
import { emptyProjectContext, type ProjectContext } from "../context/projectContext.js";

test("formatAgo is human readable", () => {
  assert.equal(formatAgo(1000), "just now");
  assert.equal(formatAgo(30_000), "30s ago");
  assert.equal(formatAgo(5 * 60_000), "5 min ago");
  assert.equal(formatAgo(2 * 3600_000), "2 h ago");
});

test("connected clients card lists chats newest first and escapes names", () => {
  const html = renderConnectedClientsCard(
    [
      { clientName: "Grok", lastActivityAt: 1000 },
      { clientName: "<img onerror=x>", tokenName: "t1", lastActivityAt: 9000 },
    ],
    10_000,
  );
  assert.match(html, /Connected chats \(2\)/);
  assert.ok(html.indexOf("&lt;img") < html.indexOf("Grok"));
  assert.doesNotMatch(html, /<img onerror/);
  assert.match(renderConnectedClientsCard([], 0), /No chat has called a tool/);
});

test("url-changed badge only renders when changed and includes dismiss button", () => {
  assert.equal(renderUrlChangedBadge(false), "");
  const html = renderUrlChangedBadge(true);
  assert.match(html, /Public URL changed/);
  assert.match(html, /data-action="dismissUrlChanged"/);
  assert.match(html, /×/);
});

test("health card reports tunnel, tools and errors", () => {
  const html = renderHealthCard({
    mcpRunning: true,
    connectionMode: "public",
    publicProvider: "cloudflare",
    toolCounts: { lite: 17, core: 40, full: 60 },
    lastError: "boom <b>",
    turboOn: true,
    sessionCount: 2,
  });
  assert.match(html, /Public tunnel \(cloudflare\)/);
  assert.match(html, /lite 17 · core 40 · full 60/);
  assert.match(html, /Turbo ON/);
  assert.match(html, /boom &lt;b&gt;/);
});

test("free-tier tip only appears when a Gemini chat is connected", () => {
  assert.equal(renderFreeTierTip([{ clientName: "Grok", lastActivityAt: 0 }]), "");
  assert.match(
    renderFreeTierTip([{ clientName: "Gemini", lastActivityAt: 0 }]),
    /one small task per message/,
  );
  assert.match(
    renderFreeTierTip([{ tokenName: "gemini-web", lastActivityAt: 0 }]),
    /Tip for Gemini/,
  );
});

const taskContext = (over: Partial<ProjectContext> = {}): ProjectContext => ({
  ...emptyProjectContext("p", []),
  currentObjective: "Add CSV export",
  activeTask: "Write tests",
  completedTodos: ["Add exporter"],
  todos: ["Update README"],
  recentFiles: [
    { path: "src/export.ts", tool: "edit_file", timestamp: new Date(9_000).toISOString() },
  ],
  lastCheck: { success: true, timestamp: new Date(10_000).toISOString() },
  history: [
    {
      field: "currentObjective",
      updatedBy: "Claude",
      summary: "Add CSV export",
      timestamp: new Date(1_000).toISOString(),
    },
  ],
  ...over,
});
const view = (over: Partial<TaskView> = {}): TaskView => ({
  mcpRunning: true,
  contextEnabled: true,
  context: taskContext(),
  now: 70_000,
  ...over,
});

test("task card shows goal, checklist, checks and files", () => {
  const html = renderTaskCard(view());
  assert.match(html, /Set by Claude, 1 min ago/);
  assert.match(html, /Add CSV export/);
  assert.match(html, /Now: Write tests/);
  assert.match(html, /\[x\] Done: Add exporter/);
  assert.match(html, /\[ \] To do: Update README/);
  assert.match(html, /Checks: Passed, 1 min ago/);
  assert.match(html, /Files changed: 1 \(export\.ts\)/);
  assert.match(html, /data-action="reviewChanges"/);
});

test("task card empty, disabled, error, stopped and stale-check states", () => {
  const empty = renderTaskCard(view({ context: emptyProjectContext("p", []) }));
  assert.match(empty, /has not shared a goal yet/);
  assert.match(empty, /copyAgentInstructions/);
  assert.match(empty, /Checks: Not run/);
  assert.match(renderTaskCard(view({ contextEnabled: false })), /turned off in settings/);
  assert.match(renderTaskCard(view({ context: undefined })), /Could not read/);
  assert.match(renderTaskCard(view({ mcpRunning: false })), /Start IDEConnect/);
  const stale = taskContext({
    lastCheck: { success: true, timestamp: new Date(5_000).toISOString() },
  });
  const staleHtml = renderTaskCard(view({ context: stale }));
  assert.match(staleHtml, /Passed, but files changed since/);
  assert.match(staleHtml, /1 file changed since checks last passed/);
});

test("task and chat cards escape model and client text", () => {
  const evil = "<img onerror=x>";
  const context = taskContext({
    currentObjective: evil,
    todos: [evil],
    completedTodos: [evil],
    recentFiles: [{ path: evil, tool: "edit_file", timestamp: new Date(9_000).toISOString() }],
  });
  const html =
    renderTaskCard(view({ context })) +
    renderConnectedClientsCard(
      [{ clientName: evil, chatId: '"><img onerror=x>', lastActivityAt: 0 }],
      0,
    ) +
    renderLiveActivity([{ tool: evil, client: evil, status: evil, durationMs: 1, path: evil }]);
  assert.doesNotMatch(html, /<img/);
});

test("chat rows offer Pause and Stop, or Resume when paused", () => {
  const row = { clientName: "Claude", chatId: "claude", lastActivityAt: 0 };
  const on = renderConnectedClientsCard(
    [{ ...row, running: { tool: "run_checks", startedAt: 0 } }],
    12_000,
  );
  assert.match(on, /Running run_checks \(12s\)/);
  assert.match(on, /aria-label="Pause Claude"/);
  assert.match(on, /aria-label="Stop Claude"/);
  assert.match(on, /data-focus-key="pause:claude"/);
  const off = renderConnectedClientsCard([{ ...row, paused: true }], 0);
  assert.match(off, /aria-label="Resume Claude"/);
  assert.match(off, /data-focus-key="pause:claude"/);
  assert.doesNotMatch(off, /stopChat/);
});

test("live announcement covers goal, checklist, checks and pauses only", () => {
  const session = { clientName: "Claude", lastActivityAt: 0, lastTool: "read_file" };
  assert.equal(
    liveAnnouncement(view(), [{ ...session, paused: true }]),
    "Goal: Add CSV export. Checklist: 1 of 2 done. Checks: Passed. Paused: Claude.",
  );
  assert.doesNotMatch(liveAnnouncement(view(), [session]), /read_file/);
});
