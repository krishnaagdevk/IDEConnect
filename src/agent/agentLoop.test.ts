import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "./agentLoop.js";
import { FakeLlmProvider } from "./providers/fake.js";
import type { AgentToolExecutor } from "./toolBridge.js";
import type { LlmMessage, LlmStreamChunk } from "./types.js";

function callTurn(...calls: Array<[string, string]>): LlmStreamChunk[] {
  return [
    ...calls.map(([id, path]): LlmStreamChunk => {
      return { type: "tool_call", call: { id, name: "edit_file", arguments: { path } } };
    }),
    { type: "done", finishReason: "tool_calls" },
  ];
}

/** Every tool call is answered in order, ids are unique, and the assistant spoke last. */
function assertClosed(history: LlmMessage[]): void {
  const ids: string[] = [];
  history.forEach((m, i) => {
    assert.notEqual(m.role, "system");
    for (const [j, call] of (m.toolCalls ?? []).entries()) {
      ids.push(call.id);
      assert.equal(history[i + 1 + j]?.role, "tool");
      assert.equal(history[i + 1 + j]?.toolCallId, call.id);
    }
  });
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(history.filter((m) => m.role === "tool").length, ids.length);
  assert.equal(history.at(-1)?.role, "assistant");
}

function makeFakeTools(
  handlers: Record<string, () => { text: string; isError: boolean }>,
): AgentToolExecutor {
  return {
    async listTools() {
      return [
        { name: "read_file", description: "read", inputSchema: {}, readOnly: true },
        { name: "edit_file", description: "edit", inputSchema: {}, readOnly: false },
        { name: "run_checks", description: "checks", inputSchema: {}, readOnly: true },
      ];
    },
    async callTool(name) {
      const fn = handlers[name];
      return fn ? fn() : { text: "ok", isError: false };
    },
    async close() {},
  };
}

describe("runAgent", () => {
  it("completes normal read -> stop flow", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "read_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Done!" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({ read_file: () => ({ text: "content", isError: false }) }),
      task: "Read a.ts",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "stop");
    assert.equal(res.finalText, "Done!");
  });

  it("stops after 3 unknown tool repair attempts", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "bad_tool_1", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "tool_call", call: { id: "2", name: "bad_tool_2", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "tool_call", call: { id: "3", name: "bad_tool_3", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({}),
      task: "Test repair limit",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "repair_limit");
  });

  it("detects stuck repeated calls and aborts after warning", async () => {
    const sameTurn = [
      {
        type: "tool_call" as const,
        call: { id: "1", name: "read_file", arguments: { path: "x.ts" } },
      },
      { type: "done" as const, finishReason: "tool_calls" as const },
    ];
    const provider = new FakeLlmProvider([sameTurn, sameTurn, sameTurn, sameTurn]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({}),
      task: "Test stuck",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "stuck");
  });

  it("injects verification reminder after mutating tool without check", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "edit_file", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "All done" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "tool_call", call: { id: "2", name: "run_checks", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Verified!" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({}),
      task: "Edit and verify",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "stop");
    assert.equal(res.finalText, "Verified!");
  });

  it("enforces maxIterations and AbortSignal", async () => {
    const loopTurn = [
      {
        type: "tool_call" as const,
        call: { id: "1", name: "read_file", arguments: { path: "a.ts" } },
      },
      { type: "done" as const, finishReason: "tool_calls" as const },
    ];
    const p1 = new FakeLlmProvider([loopTurn, loopTurn, loopTurn]);
    const r1 = await runAgent({
      provider: p1,
      tools: makeFakeTools({}),
      task: "Max iter",
      signal: new AbortController().signal,
      limits: { maxIterations: 2 },
    });
    assert.equal(r1.reason, "max_iterations");

    const ac = new AbortController();
    ac.abort();
    const r2 = await runAgent({
      provider: new FakeLlmProvider([]),
      tools: makeFakeTools({}),
      task: "Aborted",
      signal: ac.signal,
    });
    assert.equal(r2.reason, "aborted");
  });

  it("carries history into the next run with a single system message", async () => {
    const history: LlmMessage[] = [];
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "read_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Version 2" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "It was 2" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const base = {
      provider,
      tools: makeFakeTools({ read_file: () => ({ text: "v2", isError: false }) }),
      systemPrompt: "Rules",
      signal: new AbortController().signal,
      history,
    };
    await runAgent({ ...base, task: "Read a.ts" });
    await runAgent({ ...base, task: "What version?" });

    const sent = provider.recordedMessages[2];
    assert.deepEqual(
      sent.map((m) => [m.role, m.content]),
      [
        ["system", "Rules"],
        ["user", "Read a.ts"],
        ["assistant", ""],
        ["tool", "v2"],
        ["assistant", "Version 2"],
        ["user", "What version?"],
      ],
    );
    assert.equal(history.at(-1)?.content, "It was 2");
    assertClosed(history);
  });

  it("keeps the first tool result when aborted during the second", async () => {
    const history: LlmMessage[] = [];
    const ac = new AbortController();
    const tools = makeFakeTools({});
    let n = 0;
    tools.callTool = async () => {
      if (++n === 2) {
        ac.abort();
        throw new Error("Aborted");
      }
      return { text: "first done", isError: false };
    };
    await assert.rejects(
      runAgent({
        provider: new FakeLlmProvider([callTurn(["1", "a"], ["1", "b"])]),
        tools,
        task: "Edit",
        signal: ac.signal,
        history,
      }),
      /Aborted/,
    );
    assertClosed(history);
    assert.equal(history[2].content, "first done");
    assert.match(history[3].content, /^Interrupted before this tool finished/);
  });

  it("leaves history answered after a provider error, a stuck run and a repair limit", async () => {
    const signal = new AbortController().signal;
    const failed: LlmMessage[] = [];
    await assert.rejects(
      runAgent({
        provider: new FakeLlmProvider([
          () => {
            throw new Error("boom");
          },
        ]),
        tools: makeFakeTools({}),
        task: "x",
        signal,
        history: failed,
      }),
      /boom/,
    );
    assertClosed(failed);

    const stuck: LlmMessage[] = [];
    const same = callTurn(["1", "x"]);
    const r1 = await runAgent({
      provider: new FakeLlmProvider([same, same, same, same]),
      tools: makeFakeTools({}),
      task: "x",
      signal,
      history: stuck,
    });
    assert.equal(r1.reason, "stuck");
    assertClosed(stuck);

    const repair: LlmMessage[] = [];
    const bad = (id: string): LlmStreamChunk[] => [
      { type: "tool_call", call: { id, name: `bad_${id}`, arguments: {} } },
      { type: "done", finishReason: "tool_calls" },
    ];
    const r2 = await runAgent({
      provider: new FakeLlmProvider([bad("1"), bad("2"), bad("3")]),
      tools: makeFakeTools({}),
      task: "x",
      signal,
      history: repair,
    });
    assert.equal(r2.reason, "repair_limit");
    assertClosed(repair);
  });
});
