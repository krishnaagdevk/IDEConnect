import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { McpTestHarness } from "../testing/mcpHarness.js";

async function call(
  h: McpTestHarness,
  ua: string,
  method: string,
  params: Record<string, unknown>,
): Promise<{ text: string; isError?: boolean }> {
  const res = await fetch(h.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${h.token}`,
      "User-Agent": ua,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const raw = await res.text();
  const line = raw.split(/\r?\n/).find((l) => l.startsWith("data:"));
  const payload = JSON.parse(line ? line.slice(5) : raw) as {
    result?: { content?: Array<{ text?: string }>; isError?: boolean };
  };
  return {
    text: payload.result?.content?.map((c) => c.text ?? "").join("\n") ?? "",
    isError: payload.result?.isError,
  };
}

describe("several chats on one token", () => {
  let h: McpTestHarness | undefined;
  afterEach(async () => {
    await h?.dispose();
    h = undefined;
  });

  it("keeps read-tracking, undo and labels separate per chat", async () => {
    h = await McpTestHarness.create({
      toolProfile: "core",
      config: { autonomy: "unrestricted" },
    });
    const file = path.join(h.workspaceDir, "shared.txt");
    fs.writeFileSync(file, "v0\n", "utf8");

    const init = (ua: string, name: string) =>
      call(h!, ua, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name, version: "1" },
      });
    await init("ua-grok", "grok");
    await init("ua-gemini", "gemini-web");

    const grokRead = await call(h, "ua-grok", "tools/call", {
      name: "read_file",
      arguments: { path: "shared.txt" },
    });
    assert.ok(!grokRead.isError, grokRead.text);

    // Gemini never read the file: Grok's read must not count for Gemini.
    const geminiWrite = await call(h, "ua-gemini", "tools/call", {
      name: "write_file",
      arguments: { path: "shared.txt", content: "from-gemini\n" },
    });
    assert.equal(geminiWrite.isError, true);
    assert.match(geminiWrite.text, /READ_REQUIRED/);

    const grokWrite = await call(h, "ua-grok", "tools/call", {
      name: "write_file",
      arguments: { path: "shared.txt", content: "from-grok\n" },
    });
    assert.ok(!grokWrite.isError, grokWrite.text);

    // Gemini has made no edits, so a pathless undo must not revert Grok's change.
    const geminiUndo = await call(h, "ua-gemini", "tools/call", {
      name: "undo_edit",
      arguments: {},
    });
    assert.match(geminiUndo.text, /No edit history/);
    assert.equal(fs.readFileSync(file, "utf8"), "from-grok\n");

    // Both chats show up as separate connected clients.
    const names = h.services.activeClients.list().map((c) => c.clientKey);
    assert.ok(names.includes("grok"), names.join(","));
    assert.ok(
      names.some((n) => n.startsWith("gemini")),
      names.join(","),
    );
  });
});
