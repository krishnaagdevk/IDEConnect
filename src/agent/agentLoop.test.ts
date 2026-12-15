import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MCP_TOOL_DEFINITIONS } from "../mcp/toolDefinitions.js";
import { PLAN_ALLOWED_TOOLS, runAgent } from "./agentLoop.js";
import { buildAgentSystemPrompt } from "./systemPrompt.js";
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
      tools: makeFakeTools({
        run_checks: () => ({
          text: JSON.stringify({ status: "passed", allPassed: true }),
          isError: false,
        }),
      }),
      task: "Edit and verify",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "stop");
    assert.equal(res.finalText, "Verified!");
  });

  it("nudges after failing run_checks and stops once fixed and passing", async () => {
    let checkCalls = 0;
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "edit_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "tool_call", call: { id: "2", name: "run_checks", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Tried to stop while failing" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "tool_call", call: { id: "3", name: "edit_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "tool_call", call: { id: "4", name: "run_checks", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "All fixed" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({
        run_checks: () => {
          checkCalls++;
          return checkCalls === 1
            ? { text: JSON.stringify({ status: "failed", allPassed: false }), isError: false }
            : { text: JSON.stringify({ status: "passed", allPassed: true }), isError: false };
        },
      }),
      task: "Fix and verify",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "stop");
    assert.equal(res.finalText, "All fixed");
    assert.equal(checkCalls, 2);
  });

  it("ends with unverified after 3 nudges", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "edit_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Stop 1" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "Stop 2" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "Stop 3" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "Stop 4" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({}),
      task: "Edit without verify",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "unverified");
    assert.equal(res.finalText, "Stop 4");
  });

  it("allows finishing when project has no checks (not_run with no stages)", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "edit_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "tool_call", call: { id: "2", name: "run_checks", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "Done" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({
        run_checks: () => ({
          text: JSON.stringify({ status: "not_run", allPassed: false, stages: [] }),
          isError: false,
        }),
      }),
      task: "No checks project",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "stop");
  });

  it("does not treat unknown verification results as verified", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "edit_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "tool_call", call: { id: "2", name: "run_checks", arguments: {} } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "s1" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "s2" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "s3" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "s4" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({
        run_checks: () => ({
          text: JSON.stringify({ status: "running", allPassed: false }),
          isError: false,
        }),
      }),
      task: "Unknown verify",
      signal: new AbortController().signal,
    });
    assert.equal(res.reason, "unverified");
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

  it("plan mode allowlist names all exist in MCP_TOOL_DEFINITIONS", () => {
    const defined = new Set(MCP_TOOL_DEFINITIONS.map((t) => t.name));
    defined.add("agent_todos");
    for (const name of PLAN_ALLOWED_TOOLS) {
      assert.ok(defined.has(name), `Unknown tool in PLAN_ALLOWED_TOOLS: ${name}`);
    }
  });

  it("plan mode filters tools and blocks write tools even when provider calls one", async () => {
    let writeCalled = false;
    const provider = new FakeLlmProvider([
      [
        { type: "tool_call", call: { id: "1", name: "edit_file", arguments: { path: "a.ts" } } },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text", delta: "1. Edit a.ts" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const tools = makeFakeTools({
      edit_file: () => {
        writeCalled = true;
        return { text: "edited", isError: false };
      },
    });
    const history: LlmMessage[] = [];
    const res = await runAgent({
      provider,
      tools,
      task: "Plan a change",
      mode: "plan",
      systemPrompt: buildAgentSystemPrompt({ mode: "plan" }),
      signal: new AbortController().signal,
      history,
    });
    assert.equal(res.reason, "stop");
    assert.equal(writeCalled, false);
    const toolMsg = history.find((m) => m.role === "tool");
    assert.match(toolMsg?.content ?? "", /Plan mode: only read tools are available/);
    assert.match(provider.recordedMessages[0][0].content, /Plan Mode/);
  });

  it("summarises dropped turns once when history exceeds trim budget and counts usage", async () => {
    const history: LlmMessage[] = [
      { role: "user", content: `old task ${"x".repeat(600)}` },
      { role: "assistant", content: `old reply ${"y".repeat(600)}` },
      { role: "user", content: "recent task" },
      { role: "assistant", content: "recent reply" },
    ];
    const provider = new FakeLlmProvider([
      [
        { type: "text", delta: "Goal: old task. Decided X." },
        { type: "usage", usage: { inputTokens: 15, outputTokens: 5 } },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text", delta: "Final answer" },
        { type: "usage", usage: { inputTokens: 20, outputTokens: 10 } },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({}),
      task: "next",
      signal: new AbortController().signal,
      history,
      limits: { contextWindowTokens: 400 },
    });
    assert.equal(res.reason, "stop");
    assert.equal(provider.recordedMessages.length, 2);
    assert.match(history[0].content, /^Summary of the earlier part of this conversation:/);
    assert.match(history[0].content, /Goal: old task/);
    assert.deepEqual(res.totalUsage, { inputTokens: 35, outputTokens: 15 });
    assertClosed(history);
  });

  it("falls back to dropping turns if summariser throws, and skips when history fits", async () => {
    const history: LlmMessage[] = [
      { role: "user", content: `old task ${"x".repeat(600)}` },
      { role: "assistant", content: `old reply ${"y".repeat(600)}` },
    ];
    const provider = new FakeLlmProvider([
      () => {
        throw new Error("boom");
      },
      [
        { type: "text", delta: "Fallback ok" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const res = await runAgent({
      provider,
      tools: makeFakeTools({}),
      task: "next",
      signal: new AbortController().signal,
      history,
      limits: { contextWindowTokens: 400 },
    });
    assert.equal(res.reason, "stop");
    assert.equal(res.finalText, "Fallback ok");
    assertClosed(history);

    // Short history makes no extra call
    const shortHistory: LlmMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const p2 = new FakeLlmProvider([
      [
        { type: "text", delta: "ok" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    await runAgent({
      provider: p2,
      tools: makeFakeTools({}),
      task: "next",
      signal: new AbortController().signal,
      history: shortHistory,
    });
    assert.equal(p2.recordedMessages.length, 1);
  });
});
