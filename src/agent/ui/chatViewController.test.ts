import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ChatViewStateController } from "./chatViewController.js";

describe("ChatViewStateController", () => {
  it("tracks streaming text, tool cards, usage, rate-limit banner, and cancellation", () => {
    const ctrl = new ChatViewStateController();
    const signal = ctrl.startRun("Fix bug", "ckpt-1");
    assert.equal(ctrl.state.running, true);
    assert.equal(ctrl.state.checkpointId, "ckpt-1");

    ctrl.applyEvent({ type: "rate_limit", message: "Rate limited, waiting 5s…", delayMs: 5000 });
    assert.equal(ctrl.state.rateLimitMessage, "Rate limited, waiting 5s…");

    ctrl.applyEvent({ type: "text", delta: "Checking" });
    assert.equal(ctrl.state.rateLimitMessage, undefined);
    assert.equal(ctrl.state.turns[1].text, "Checking");

    ctrl.applyEvent({
      type: "tool_start",
      call: { id: "c1", name: "read_file", arguments: { path: "a.ts" } },
    });
    ctrl.applyEvent({
      type: "tool_end",
      call: { id: "c1", name: "read_file", arguments: { path: "a.ts" } },
      result: "ok",
      isError: false,
      durationMs: 12,
    });
    assert.equal(ctrl.state.turns[1].toolCalls[0].durationMs, 12);

    ctrl.cancelRun();
    assert.equal(signal.aborted, true);
    assert.equal(ctrl.state.running, true);
    ctrl.endRun();
    assert.equal(ctrl.state.running, false);
  });

  it("adds usage across runs, explains early endings and resets only when idle", () => {
    const ctrl = new ChatViewStateController();
    for (const task of ["one", "two"]) {
      ctrl.startRun(task);
      ctrl.applyEvent({ type: "usage", totalUsage: { inputTokens: 1, outputTokens: 1 } });
      ctrl.applyEvent({ type: "usage", totalUsage: { inputTokens: 10, outputTokens: 2 } });
      ctrl.applyEvent({ type: "done", finalText: "", iterations: 1, reason: "token_budget" });
      assert.equal(ctrl.state.running, true);
      assert.match(ctrl.state.error ?? "", /token limit/);
      ctrl.reset();
      assert.ok(ctrl.state.turns.length > 0);
      ctrl.endRun();
    }
    assert.deepEqual(ctrl.state.totalUsage, { inputTokens: 20, outputTokens: 4 });

    ctrl.history.push({ role: "user", content: "x" });
    ctrl.state.checkpointId = "ckpt";
    ctrl.reset();
    assert.deepEqual(ctrl.state.turns, []);
    assert.deepEqual(ctrl.history, []);
    assert.deepEqual(ctrl.state.totalUsage, { inputTokens: 0, outputTokens: 0 });
    assert.equal(ctrl.state.error, undefined);
    assert.equal(ctrl.state.checkpointId, undefined);

    ctrl.startRun("three");
    ctrl.applyEvent({ type: "usage", totalUsage: { inputTokens: 3, outputTokens: 1 } });
    assert.deepEqual(ctrl.state.totalUsage, { inputTokens: 3, outputTokens: 1 });
  });

  it("shows a plain message when stopped unverified", () => {
    const ctrl = new ChatViewStateController();
    ctrl.startRun("Fix");
    ctrl.applyEvent({ type: "done", finalText: "done", iterations: 4, reason: "unverified" });
    assert.match(ctrl.state.error ?? "", /checks still fail/i);
  });

  it("sets awaitingPlanApproval on plan-mode stop and approvePlan switches to act with history intact", () => {
    const ctrl = new ChatViewStateController();
    ctrl.setPlanMode(true);
    ctrl.startRun("Plan it");
    ctrl.history.push(
      { role: "user", content: "Plan it" },
      { role: "assistant", content: "1. Do X" },
    );
    ctrl.applyEvent({ type: "done", finalText: "1. Do X", iterations: 1, reason: "stop" });
    ctrl.endRun();
    assert.equal(ctrl.state.awaitingPlanApproval, true);
    assert.equal(ctrl.state.planMode, true);

    ctrl.approvePlan();
    assert.equal(ctrl.state.planMode, false);
    assert.equal(ctrl.state.awaitingPlanApproval, false);
    assert.equal(ctrl.history.length, 2);

    const snap = ctrl.snapshot();
    ctrl.setPlanMode(true);
    const snap2 = ctrl.snapshot();
    const ctrl2 = new ChatViewStateController();
    ctrl2.restore(snap2);
    assert.equal(ctrl2.state.planMode, true);
    assert.equal(snap.planMode, false);
  });
});
