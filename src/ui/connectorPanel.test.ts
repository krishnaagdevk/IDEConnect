import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { escapeHtml, renderHeaderActions } from "./connectorPanel.js";

describe("connectorPanel XSS & CSP hardening", () => {
  it("escapes hostile characters including single quotes, backslashes, and HTML tags", () => {
    const hostile = `foo\\' onclick="alert('xss')"\n<script>`;
    const escaped = escapeHtml(hostile);
    assert.doesNotMatch(escaped, /<script>/);
    assert.match(escaped, /&#39;/);
    assert.match(escaped, /&quot;/);
  });

  it("has no inline onclick handlers or unsafe-inline script CSP in UI templates", () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/ui/connectorPanel.ts"),
      "utf8",
    );
    const permSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/ui/permissionsViewHtml.ts"),
      "utf8",
    );
    assert.equal(/\bonclick=/i.test(panelSrc), false);
    assert.equal(/\bonfocus=/i.test(panelSrc), false);
    assert.equal(/\bonclick=/i.test(permSrc), false);
    assert.equal(/script-src 'unsafe-inline'/i.test(panelSrc), false);
  });
});

describe("renderHeaderActions", () => {
  it("renders Play and Restart buttons when stopped", () => {
    const html = renderHeaderActions(false, false);
    const buttons = html.match(/<button\b/g) ?? [];
    assert.equal(buttons.length, 2);
    assert.match(html, /data-action="start"/);
    assert.match(html, /▶/);
    assert.match(html, /data-action="restart"/);
    assert.match(html, /↻/);
    assert.doesNotMatch(html, /data-action="stop"/);
  });

  it("renders Pause and Restart buttons when running", () => {
    const html = renderHeaderActions(true, false);
    const buttons = html.match(/<button\b/g) ?? [];
    assert.equal(buttons.length, 2);
    assert.match(html, /data-action="stop"/);
    assert.match(html, /⏸/);
    assert.match(html, /data-action="restart"/);
    assert.match(html, /↻/);
    assert.doesNotMatch(html, /data-action="start"/);
    assert.doesNotMatch(html, /■/);
  });

  it("disables Play while starting", () => {
    const html = renderHeaderActions(false, true);
    assert.match(html, /data-action="start"[^>]*disabled/);
  });
});
