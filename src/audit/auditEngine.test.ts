import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSessionId, tokenSessionState } from "./auditEngine.js";

test("resolveSessionId prunes idle token sessions when a new one starts", () => {
  tokenSessionState.clear();
  const idle = 30 * 60 * 1000;
  resolveSessionId({ tokenId: "old", now: 0 });
  assert.ok(tokenSessionState.has("old"));
  const same = resolveSessionId({ tokenId: "fresh", now: idle + 10 });
  assert.equal(resolveSessionId({ tokenId: "fresh", now: idle + 20 }), same);
  assert.equal(tokenSessionState.has("old"), false);
  tokenSessionState.clear();
});
