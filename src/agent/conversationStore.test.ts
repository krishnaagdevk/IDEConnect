import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildSnapshot,
  deleteConversation,
  migrateLegacyConversation,
  parseConversationList,
  parseSnapshot,
  renameConversation,
  upsertConversation,
  type StoredConversation,
} from "./conversationStore.js";
import { ChatViewStateController } from "./ui/chatViewController.js";
import type { LlmMessage } from "./types.js";

const turn = (text: string, role: "user" | "assistant" = "user") => ({
  id: text,
  role,
  text,
  toolCalls: [],
});

describe("conversation snapshots", () => {
  it("survives a JSON round trip", () => {
    const history: LlmMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const snap = buildSnapshot({
      turns: [turn("hi"), turn("hello", "assistant")],
      history,
      totalUsage: { inputTokens: 5, outputTokens: 7 },
      checkpointId: "ckpt",
    });
    const back = parseSnapshot(JSON.parse(JSON.stringify(snap)));
    assert.deepEqual(back?.history, history);
    assert.equal(back?.turns.length, 2);
    assert.deepEqual(back?.totalUsage, { inputTokens: 5, outputTokens: 7 });
    assert.equal(back?.checkpointId, "ckpt");
  });

  it("drops oldest turns at a user message when the history is too big", () => {
    const big = "x".repeat(150_000);
    const history: LlmMessage[] = [];
    for (let i = 0; i < 5; i++) {
      history.push({ role: "user", content: `q${i}` });
      history.push({
        role: "assistant",
        content: "",
        toolCalls: [{ id: `c${i}`, name: "read_file", arguments: {} }],
      });
      history.push({ role: "tool", toolCallId: `c${i}`, content: big });
      history.push({ role: "assistant", content: `a${i}` });
    }
    const snap = buildSnapshot({
      turns: [],
      history,
      totalUsage: { inputTokens: 0, outputTokens: 0 },
    });
    assert.ok(JSON.stringify(snap.history).length <= 400_000);
    assert.equal(snap.history[0].role, "user");
    assert.equal(snap.history.at(-1)?.content, "a4");
  });

  it("keeps only the latest 60 turns", () => {
    const turns = Array.from({ length: 80 }, (_, i) => turn(`t${i}`));
    const snap = buildSnapshot({
      turns,
      history: [],
      totalUsage: { inputTokens: 0, outputTokens: 0 },
    });
    assert.equal(snap.turns.length, 60);
    assert.equal(snap.turns[0].text, "t20");
  });

  it("rejects data it did not write", () => {
    assert.equal(parseSnapshot(undefined), undefined);
    assert.equal(parseSnapshot("text"), undefined);
    assert.equal(parseSnapshot({ version: 2, turns: [], history: [], totalUsage: {} }), undefined);
    assert.equal(
      parseSnapshot({ version: 1, turns: [{ role: "robot" }], history: [], totalUsage: {} }),
      undefined,
    );
    assert.equal(
      parseSnapshot({ version: 1, turns: [], history: [{ role: "user" }], totalUsage: {} }),
      undefined,
    );
  });

  it("answers a tool call that was cut off so the history can be resent", () => {
    const back = parseSnapshot({
      version: 1,
      savedAt: 1,
      turns: [],
      totalUsage: { inputTokens: 0, outputTokens: 0 },
      history: [
        { role: "user", content: "go" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "a", name: "run_checks", arguments: {} }],
        },
      ],
    });
    const roles = back?.history.map((m) => m.role);
    assert.deepEqual(roles, ["user", "assistant", "tool", "assistant"]);
  });
});

describe("ChatViewStateController restore", () => {
  it("loads a snapshot, keeps counting tokens from it, and ignores restore while running", () => {
    const ctrl = new ChatViewStateController();
    const snap = buildSnapshot({
      turns: [turn("hi")],
      history: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "yo" },
      ],
      totalUsage: { inputTokens: 10, outputTokens: 4 },
    });
    ctrl.restore(snap);
    assert.equal(ctrl.history.length, 2);
    assert.equal(ctrl.state.turns.length, 1);

    ctrl.startRun("next");
    ctrl.applyEvent({ type: "usage", totalUsage: { inputTokens: 3, outputTokens: 1 } });
    assert.deepEqual(ctrl.state.totalUsage, { inputTokens: 13, outputTokens: 5 });

    ctrl.restore(buildSnapshot({ turns: [], history: [], totalUsage: snap.totalUsage }));
    assert.equal(ctrl.history.length, 2);
  });
});

describe("conversation list management", () => {
  it("migrates legacy single conversation, caps list at 30, and supports rename and delete", () => {
    const legacy = buildSnapshot({
      turns: [turn("Fix the login bug")],
      history: [{ role: "user", content: "Fix the login bug" }],
      totalUsage: { inputTokens: 1, outputTokens: 1 },
    });
    const migrated = migrateLegacyConversation(legacy, undefined);
    assert.equal(migrated.length, 1);
    assert.match(migrated[0].title, /Fix the login bug/);

    let list: StoredConversation[] = [];
    for (let i = 0; i < 35; i++) {
      list = upsertConversation(list, {
        id: `c-${i}`,
        title: `Chat ${i}`,
        updatedAt: 1000 + i,
        snapshot: legacy,
      });
    }
    assert.equal(list.length, 30);
    assert.equal(list[0].id, "c-34");

    list = renameConversation(list, "c-34", "Renamed chat");
    assert.equal(list[0].title, "Renamed chat");

    list = deleteConversation(list, "c-34");
    assert.equal(list.length, 29);
    assert.equal(parseConversationList(JSON.parse(JSON.stringify(list))).length, 29);
  });
});
