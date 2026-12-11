import { test } from "node:test";
import assert from "node:assert/strict";
import { turboIndicator } from "./turboIndicator.js";

test("turboIndicator is hidden when off and shows a countdown when timed", () => {
  assert.equal(turboIndicator(false), undefined);
  assert.equal(turboIndicator(true)?.text, "$(zap) Turbo ON");
  assert.equal(turboIndicator(true, 61_000)?.text, "$(zap) Turbo ON · 2m");
  assert.equal(turboIndicator(true, 1)?.text, "$(zap) Turbo ON · 1m");
});
