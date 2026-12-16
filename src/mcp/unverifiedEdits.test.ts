import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clearChatEdits,
  formatUnverifiedReminder,
  getUnverifiedEditCount,
  recordChatEdit,
  resetUnverifiedEditsForTests,
} from "./unverifiedEdits.js";

describe("unverifiedEdits", () => {
  it("tracks edited files per chatId and clears when checks pass", () => {
    resetUnverifiedEditsForTests();
    assert.equal(getUnverifiedEditCount("c1"), 0);
    assert.equal(formatUnverifiedReminder("c1"), undefined);

    recordChatEdit("c1", "src/a.ts");
    recordChatEdit("c1", "src/a.ts");
    recordChatEdit("c1", "src/b.ts");
    recordChatEdit("c2", "src/c.ts");

    assert.equal(getUnverifiedEditCount("c1"), 2);
    assert.equal(getUnverifiedEditCount("c2"), 1);
    assert.equal(
      formatUnverifiedReminder("c1"),
      "2 files changed since checks last passed. Run run_checks before saying you are done.",
    );
    assert.equal(
      formatUnverifiedReminder("c2"),
      "1 file changed since checks last passed. Run run_checks before saying you are done.",
    );

    clearChatEdits("c1");
    assert.equal(getUnverifiedEditCount("c1"), 0);
    assert.equal(getUnverifiedEditCount("c2"), 1);
  });
});
