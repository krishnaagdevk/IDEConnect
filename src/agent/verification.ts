export type VerifyOutcome = "passed" | "failed" | "unknown";

function classifyChecksPayload(payload: Record<string, unknown>): VerifyOutcome {
  const status = payload.status;
  if (status === "passed") {
    return "passed";
  }
  if (status === "failed" || status === "timed_out") {
    return "failed";
  }
  if (status === "not_run") {
    const stages = payload.stages;
    const missing = payload.missing;
    const noStages = stages === undefined || (Array.isArray(stages) && stages.length === 0);
    const noMissing = missing === undefined || (Array.isArray(missing) && missing.length === 0);
    return noStages && noMissing ? "passed" : "unknown";
  }
  return "unknown";
}

/**
 * Classifies the JSON output of verification tools (`run_checks`, `apply_and_verify`, `run_tests`).
 */
export function verifyOutcome(toolName: string, resultText: string): VerifyOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    const idx = resultText.indexOf("{");
    if (idx > 0) {
      try {
        parsed = JSON.parse(resultText.slice(idx));
      } catch {
        return "unknown";
      }
    } else {
      return "unknown";
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "unknown";
  }
  const obj = parsed as Record<string, unknown>;

  if (toolName === "run_checks") {
    return classifyChecksPayload(obj);
  }

  if (toolName === "apply_and_verify") {
    const verification = obj.verification;
    if (!verification || typeof verification !== "object" || Array.isArray(verification)) {
      return "unknown";
    }
    return classifyChecksPayload(verification as Record<string, unknown>);
  }

  if (toolName === "run_tests") {
    if (obj.status !== "done") {
      return "unknown";
    }
    if (obj.timedOut === true) {
      return "failed";
    }
    if (typeof obj.success === "boolean") {
      return obj.success ? "passed" : "failed";
    }
    if (typeof obj.exitCode === "number") {
      return obj.exitCode === 0 ? "passed" : "failed";
    }
    return "unknown";
  }

  return "unknown";
}
