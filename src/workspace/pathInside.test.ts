import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { isInsideRoot, relativeInsideRoot } from "./pathInside.js";

const root = path.resolve("/tmp/ws");

test("isInsideRoot handles root, children, siblings and traversal", () => {
  assert.equal(isInsideRoot(root, root), true);
  assert.equal(relativeInsideRoot(root, root), "");
  assert.equal(isInsideRoot(root, path.join(root, "src", "a.ts")), true);
  assert.equal(isInsideRoot(root, path.join(root, "..foo")), true);
  assert.equal(isInsideRoot(root, path.join(root, "..", "other")), false);
  assert.equal(isInsideRoot(root, path.resolve("/tmp/ws-evil")), false);
  assert.equal(relativeInsideRoot(root, path.join(root, "a", "b")), path.join("a", "b"));
});
