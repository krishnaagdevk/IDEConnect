import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingPathLockCount, withPathLock } from "./pathLock.js";

test("withPathLock serializes same-path work and cleans up", async () => {
  const order: string[] = [];
  const slow = withPathLock("/tmp/x", async () => {
    order.push("a-start");
    await new Promise((r) => setTimeout(r, 30));
    order.push("a-end");
  });
  const fast = withPathLock("/tmp/x", async () => {
    order.push("b");
  });
  await Promise.all([slow, fast]);
  assert.deepEqual(order, ["a-start", "a-end", "b"]);
  assert.equal(pendingPathLockCount(), 0);
});

test("withPathLock lets different paths run in parallel and survives errors", async () => {
  const order: string[] = [];
  await Promise.all([
    withPathLock("/tmp/p1", async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push("p1");
    }),
    withPathLock("/tmp/p2", async () => {
      order.push("p2");
    }),
  ]);
  assert.deepEqual(order, ["p2", "p1"]);
  await assert.rejects(
    withPathLock("/tmp/p3", async () => {
      throw new Error("boom");
    }),
  );
  assert.equal(await withPathLock("/tmp/p3", async () => "ok"), "ok");
});
