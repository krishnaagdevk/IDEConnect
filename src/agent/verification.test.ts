import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { verifyOutcome } from "./verification.js";

describe("verifyOutcome", () => {
  it("classifies run_checks statuses", () => {
    assert.equal(
      verifyOutcome("run_checks", JSON.stringify({ status: "passed", allPassed: true })),
      "passed",
    );
    assert.equal(
      verifyOutcome("run_checks", JSON.stringify({ status: "failed", allPassed: false })),
      "failed",
    );
    assert.equal(
      verifyOutcome("run_checks", JSON.stringify({ status: "timed_out", allPassed: false })),
      "failed",
    );
    assert.equal(
      verifyOutcome("run_checks", JSON.stringify({ status: "running", allPassed: false })),
      "unknown",
    );
    assert.equal(
      verifyOutcome(
        "run_checks",
        JSON.stringify({ status: "not_run", allPassed: false, stages: [], missing: [] }),
      ),
      "passed",
    );
    assert.equal(
      verifyOutcome(
        "run_checks",
        JSON.stringify({ status: "not_run", allPassed: false, stages: [], missing: ["test"] }),
      ),
      "unknown",
    );
  });

  it("classifies apply_and_verify using its verification field", () => {
    assert.equal(
      verifyOutcome(
        "apply_and_verify",
        JSON.stringify({ verification: { status: "passed", allPassed: true } }),
      ),
      "passed",
    );
    assert.equal(
      verifyOutcome(
        "apply_and_verify",
        JSON.stringify({ verification: { status: "failed", allPassed: false } }),
      ),
      "failed",
    );
    assert.equal(
      verifyOutcome(
        "apply_and_verify",
        JSON.stringify({ verification: { status: "not_run", stages: [] } }),
      ),
      "passed",
    );
    assert.equal(verifyOutcome("apply_and_verify", JSON.stringify({ edited: "a.ts" })), "unknown");
  });

  it("classifies run_tests statuses", () => {
    assert.equal(
      verifyOutcome(
        "run_tests",
        JSON.stringify({ status: "done", success: true, exitCode: 0, timedOut: false }),
      ),
      "passed",
    );
    assert.equal(
      verifyOutcome(
        "run_tests",
        JSON.stringify({ status: "done", success: false, exitCode: 1, timedOut: false }),
      ),
      "failed",
    );
    assert.equal(
      verifyOutcome(
        "run_tests",
        JSON.stringify({ status: "done", success: true, exitCode: 0, timedOut: true }),
      ),
      "failed",
    );
    assert.equal(
      verifyOutcome("run_tests", JSON.stringify({ status: "running", job_id: "j1" })),
      "unknown",
    );
    assert.equal(verifyOutcome("run_tests", JSON.stringify({ status: "not_run" })), "unknown");
  });

  it("handles [project: ...] prefix added by toolBridge and returns unknown for invalid JSON", () => {
    assert.equal(
      verifyOutcome(
        "run_checks",
        `[project: app]\n${JSON.stringify({ status: "passed", allPassed: true })}`,
      ),
      "passed",
    );
    assert.equal(verifyOutcome("run_checks", "not json"), "unknown");
    assert.equal(verifyOutcome("read_file", JSON.stringify({ status: "passed" })), "unknown");
  });
});
