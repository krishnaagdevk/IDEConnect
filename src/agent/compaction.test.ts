import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  closeHistory,
  compactMessages,
  estimateMessagesTokens,
  summariseTurns,
  trimHistory,
} from "./compaction.js";
import { FakeLlmProvider } from "./providers/fake.js";
import type { LlmMessage } from "./types.js";

describe("compactMessages", () => {
  it("compacts older tool results while preserving tool call/result pairing and recent turns", () => {
    const messages: LlmMessage[] = [
      { role: "system", content: "Rules" },
      { role: "user", content: "Do work" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.ts" } }],
      },
      { role: "tool", toolCallId: "c1", toolName: "read_file", content: "x".repeat(4000) },
      ...Array.from({ length: 8 }, (_, i) => ({
        role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        content: `turn ${i}`,
      })),
    ];

    const compacted = compactMessages(messages, 1000);
    assert.equal(compacted.length, messages.length);
    const oldToolMsg = compacted[3];
    assert.equal(oldToolMsg.toolCallId, "c1");
    assert.ok(oldToolMsg.content.startsWith("[compacted read_file"));
    assert.equal(compacted[compacted.length - 1].content, "turn 7");
  });
});

describe("history helpers", () => {
  const call = (id: string) => ({ id, name: "read_file", arguments: {} });
  const result = (id: string, content: string): LlmMessage => ({
    role: "tool",
    toolCallId: id,
    toolName: "read_file",
    content,
  });

  it("closeHistory makes ids unique and safe and drops system and orphan messages", () => {
    const closed = closeHistory([
      { role: "system", content: "Rules" },
      result("orphan", "lost"),
      { role: "user", content: "go" },
      { role: "assistant", content: "", toolCalls: [call("call_0"), call("call_0")] },
      result("call_0", "one"),
      result("call_0", "two"),
      { role: "assistant", content: "", toolCalls: [call("a.b:c")] },
      result("a.b:c", "three"),
      { role: "assistant", content: "  " },
    ]);
    assert.deepEqual(
      closed.map((m) => m.toolCallId ?? m.toolCalls?.map((c) => c.id).join() ?? m.content),
      ["go", "call_h1,call_h2", "call_h1", "call_h2", "call_h3", "call_h3", "(no text)"],
    );
    assert.deepEqual(
      closed.filter((m) => m.role === "tool").map((m) => m.content),
      ["one", "two", "three"],
    );
    assert.deepEqual(closeHistory(closed), closed);
    assert.deepEqual(closeHistory([]), []);
  });

  it("trimHistory cuts only at a user message and lands under 25% of the window", () => {
    const turn = (n: number): LlmMessage[] => [
      { role: "user", content: `task ${n} ${"u".repeat(400)}` },
      { role: "assistant", content: "", toolCalls: [call(`c${n}`)] },
      result(`c${n}`, "r".repeat(100)),
      { role: "assistant", content: "done" },
    ];
    const history = [1, 2, 3, 4, 5, 6].flatMap(turn);
    const trimmed = trimHistory(history, 2000);
    assert.ok(trimmed.length > 0 && trimmed.length < history.length);
    assert.equal(trimmed[0].role, "user");
    assert.ok(estimateMessagesTokens(trimmed) <= 500);
    assert.deepEqual(trimHistory(turn(1), 100), []);
  });

  it("does not compact an already compacted result", () => {
    const messages: LlmMessage[] = [
      result("c1", "x".repeat(4000)),
      ...Array.from({ length: 8 }, (): LlmMessage => ({ role: "user", content: "u".repeat(500) })),
    ];
    const once = compactMessages(messages, 100);
    assert.match(once[0].content, /\(ok\)/);
    assert.equal(compactMessages(once, 100)[0].content, once[0].content);
  });

  it("summariseTurns sends only tool names and first line, and returns undefined on error", async () => {
    const provider = new FakeLlmProvider([
      [
        { type: "text", delta: "Summary text" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const summary = await summariseTurns(
      provider,
      [
        { role: "user", content: "Fix bug" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "run_command", arguments: {} }],
        },
        {
          role: "tool",
          toolCallId: "c1",
          toolName: "run_command",
          content: "first line\nSECRET_KEY=12345",
        },
        { role: "assistant", content: "Done" },
      ],
      new AbortController().signal,
    );
    assert.equal(summary, "Summary text");
    const promptSent = provider.recordedMessages[0].map((m) => m.content).join("\n");
    assert.ok(promptSent.includes("run_command"));
    assert.ok(promptSent.includes("first line"));
    assert.ok(!promptSent.includes("SECRET_KEY=12345"));

    const throwing = new FakeLlmProvider([
      () => {
        throw new Error("network fail");
      },
    ]);
    const fallback = await summariseTurns(
      throwing,
      [{ role: "user", content: "hi" }],
      new AbortController().signal,
    );
    assert.equal(fallback, undefined);
  });
});
