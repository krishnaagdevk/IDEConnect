import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApprovalPrompt } from "./approvalPrompt.js";

test("buildApprovalPrompt: consistent buttons, risk badge, modal only for high risk", () => {
  const low = buildApprovalPrompt({
    what: "create",
    target: "src/a.ts",
    risk: "low",
    client: "Gemini",
  });
  assert.deepEqual(low.buttons, ["Allow", "Deny"]);
  assert.equal(low.modal, false);
  assert.match(low.message, /Low risk/);
  assert.match(low.message, /Gemini wants to create:/);

  const high = buildApprovalPrompt({
    what: "permanently delete",
    target: ".env",
    risk: "high",
    client: "Grok",
    details: ["This file may contain secrets."],
    sessionLabel: "Allow src/ (Session)",
  });
  assert.deepEqual(high.buttons, ["Allow", "Allow src/ (Session)", "Deny"]);
  assert.equal(high.modal, true);
  assert.match(high.message, /HIGH RISK/);
  assert.match(high.message, /may contain secrets/);
});
