import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_IDECONNECT_ERROR_CODES,
  IDEConnectError,
  nextStepForCode,
  toIDEConnectError,
  toolErrorFromIDEConnect,
} from "./errors.js";

test("LB-P2-T01: every IDEConnectErrorCode has a non-empty next_step without mentioning Turbo", () => {
  for (const code of ALL_IDECONNECT_ERROR_CODES) {
    const step = nextStepForCode(code);
    assert.ok(step && step.trim().length > 0, `Missing next_step for ${code}`);
    assert.ok(!/turbo/i.test(step), `next_step for ${code} must not mention Turbo`);
  }
});

test("LB-P2-T01: toolErrorFromIDEConnect returns text + JSON envelope + structuredContent", () => {
  const err = new IDEConnectError("USER_PERMISSION_DENIED", "User clicked Deny");
  const res = toolErrorFromIDEConnect(err);
  assert.equal(res.isError, true);
  assert.equal(res.content.length, 2);
  assert.ok(res.content[0]!.text.includes("[USER_PERMISSION_DENIED]"));
  assert.ok(!/turbo/i.test(res.content[0]!.text));
  const parsed = JSON.parse(res.content[1]!.text);
  assert.equal(parsed.error.code, "USER_PERMISSION_DENIED");
  assert.equal(parsed.error.retryable, false);
  assert.ok(parsed.error.next_step.includes("The user declined"));
  assert.deepEqual(res.structuredContent, parsed);
});

test("LB-P2-T01: toIDEConnectError converts plain Error into coded IDEConnectError", () => {
  const coded = toIDEConnectError(new Error("Invalid URL."));
  assert.equal(coded.code, "INVALID_ARGUMENT");
  const unknown = toIDEConnectError(new Error("Something unexpected"));
  assert.equal(unknown.code, "OPERATION_NOT_SUPPORTED");
});
