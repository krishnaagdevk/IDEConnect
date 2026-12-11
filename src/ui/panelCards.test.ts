import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatAgo,
  renderFreeTierTip,
  renderConnectedClientsCard,
  renderHealthCard,
  renderUrlChangedBadge,
} from "./panelCards.js";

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

test("url-changed badge only renders when changed", () => {
  assert.equal(renderUrlChangedBadge(false), "");
  assert.match(renderUrlChangedBadge(true), /Public URL changed/);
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
