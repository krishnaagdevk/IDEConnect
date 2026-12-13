import { test } from "node:test";
import assert from "node:assert/strict";
import { FailedAuthLimiter, rateLimitKey } from "./authRateLimit.js";

test("rateLimitKey ignores spoofable forwarded headers unless a tunnel is active", () => {
  assert.equal(rateLimitKey("127.0.0.1", "6.6.6.6", false), "127.0.0.1");
  assert.equal(rateLimitKey("203.0.113.9", "6.6.6.6", true), "203.0.113.9");
});

test("rateLimitKey uses the last hop (appended by the tunnel), not the spoofed first", () => {
  assert.equal(rateLimitKey("::1", "6.6.6.6, 198.51.100.7", true), "198.51.100.7");
  assert.equal(rateLimitKey("::1", ["1.1.1.1", "198.51.100.8"], true), "198.51.100.8");
  assert.equal(rateLimitKey("::1", undefined, true), "::1");
});

test("FailedAuthLimiter limits after the threshold, expires, and stays bounded", () => {
  let t = 0;
  const l = new FailedAuthLimiter(() => t, 3, 1000, 5);
  for (let i = 0; i < 3; i++) l.record("a");
  assert.equal(l.isLimited("a"), true);
  assert.equal(l.isLimited("b"), false);
  t = 1500;
  assert.equal(l.isLimited("a"), false);
  for (let i = 0; i < 20; i++) l.record(`k${i}`);
  assert.ok(l.size <= 5);
});
