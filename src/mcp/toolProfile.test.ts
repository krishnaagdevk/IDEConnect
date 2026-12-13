import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { McpTestHarness } from "../testing/mcpHarness.js";
import { MCP_TOOL_DEFINITIONS, isToolInProfile, type ToolProfile } from "./toolDefinitions.js";

const namesIn = (profile: ToolProfile) =>
  MCP_TOOL_DEFINITIONS.filter((t) => isToolInProfile(t.name, profile))
    .map((t) => t.name)
    .sort();

describe("tool profile when none is configured", () => {
  let harness: McpTestHarness;
  afterEach(() => harness.dispose());

  // initialize + tools/list as one client, carrying the session id when stateful.
  async function toolsFor(
    sessionMode: "stateless" | "stateful",
    clientName: string,
    route = "",
  ): Promise<string[]> {
    harness = await McpTestHarness.create({ sessionMode, toolProfile: undefined });
    let sessionId: string | null = null;
    const post = async (method: string, params: Record<string, unknown>) => {
      const res = await fetch(harness.url + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${harness.token}`,
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      sessionId ??= res.headers.get("mcp-session-id");
      const raw = await res.text();
      const data = raw.startsWith("{") ? raw : (raw.match(/^data: (\{.*)$/m)?.[1] ?? "{}");
      return JSON.parse(data) as { result?: { tools?: Array<{ name: string }> } };
    };
    await post("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: clientName, version: "1" },
    });
    assert.equal(sessionId !== null, sessionMode === "stateful");
    const listed = await post("tools/list", {});
    return (listed.result?.tools ?? []).map((t) => t.name).sort();
  }

  for (const mode of ["stateless", "stateful"] as const) {
    it(`gives a Gemini client the lite tools (${mode})`, async () => {
      assert.deepEqual(await toolsFor(mode, "gemini-cli"), namesIn("lite"));
    });

    it(`gives another client the core tools (${mode})`, async () => {
      assert.deepEqual(await toolsFor(mode, "claude-ai"), namesIn("core"));
    });
  }

  it("honours /mcp/lite in stateful mode", async () => {
    assert.deepEqual(await toolsFor("stateful", "claude-ai", "/lite"), namesIn("lite"));
  });
});
