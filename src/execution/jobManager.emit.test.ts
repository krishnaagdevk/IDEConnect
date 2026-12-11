import { test } from "node:test";
import assert from "node:assert/strict";
import { safeEmitEnd } from "./jobManager.js";

test("safeEmitEnd holds back partial trailing line while running", () => {
  assert.equal(safeEmitEnd("abc\nsk-ant-par", 0, true), 4);
  assert.equal(safeEmitEnd("partial", 0, true), 0);
  assert.equal(safeEmitEnd("partial", 0, false), 7);
  assert.equal(safeEmitEnd("x".repeat(5000), 0, true), 5000 - 256);
});
