import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldShowAutonomyNotice, turboIndicator, turboOffLevel } from "./turboIndicator.js";

test("turboIndicator is hidden when off and shows a countdown when timed", () => {
  assert.equal(turboIndicator(false), undefined);
  assert.equal(turboIndicator(true)?.text, "$(zap) Turbo ON");
  assert.equal(turboIndicator(true, 61_000)?.text, "$(zap) Turbo ON · 2m");
  assert.equal(turboIndicator(true, 1)?.text, "$(zap) Turbo ON · 1m");
});

test("turboOffLevel restores ask, otherwise the default", () => {
  assert.equal(turboOffLevel("ask"), "ask");
  assert.equal(turboOffLevel("workspace-auto"), "workspace-auto");
  assert.equal(turboOffLevel("full"), "workspace-auto");
  assert.equal(turboOffLevel(undefined), "workspace-auto");
});

test("shouldShowAutonomyNotice only for finished setups on the implicit default", () => {
  const base = {
    explicitlySet: false,
    legacyTurbo: false,
    completedSetup: true,
    alreadyHandled: false,
  };
  assert.equal(shouldShowAutonomyNotice(base), true);
  assert.equal(shouldShowAutonomyNotice({ ...base, completedSetup: false }), false);
  assert.equal(shouldShowAutonomyNotice({ ...base, explicitlySet: true }), false);
  assert.equal(shouldShowAutonomyNotice({ ...base, legacyTurbo: true }), false);
  assert.equal(shouldShowAutonomyNotice({ ...base, alreadyHandled: true }), false);
});
