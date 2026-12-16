import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CONTINUE_CHAT_TARGETS } from "../connectionService.js";

describe("CONTINUE_CHAT_TARGETS", () => {
  it("lists Claude, ChatGPT, Gemini, Grok, and Kimi with https URLs", () => {
    const labels = CONTINUE_CHAT_TARGETS.map((t) => t.label);
    assert.deepEqual(labels, ["Claude", "ChatGPT", "Gemini", "Grok", "Kimi"]);
    for (const t of CONTINUE_CHAT_TARGETS) {
      assert.match(t.url, /^https:\/\//);
    }
  });
});
