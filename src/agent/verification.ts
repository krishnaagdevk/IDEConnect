export type VerifyOutcome = "passed" | "failed" | "unknown";

export interface VerifyDetails {
  outcome: VerifyOutcome;
  failedStages: string[];
  passedStages: string[];
}

export function isDocOnlyPath(filePath: string): boolean {
  return (
    /\.(md|mdx|txt|rst|adoc)$/i.test(filePath) ||
    /(?:^|[\\/])(README|LICENSE|CHANGELOG)(?:\.[^.\\/]+)?$/i.test(filePath)
  );
}

function parseVerifyJson(resultText: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    const idx = resultText.indexOf("{");
    if (idx > 0) {
      try {
        parsed = JSON.parse(resultText.slice(idx));
      } catch {
        return undefined;
      }
    } else {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  return parsed as Record<string, unknown>;
}

function classifyChecksPayload(payload: Record<string, unknown>): VerifyDetails {
  const stages = Array.isArray(payload.stages) ? payload.stages : [];
  const failedStages: string[] = [];
  const passedStages: string[] = [];
  for (const s of stages) {
    if (s && typeof s === "object" && !Array.isArray(s)) {
      const rec = s as Record<string, unknown>;
      if (typeof rec.name === "string") {
        if (rec.status === "passed") {
          passedStages.push(rec.name);
        } else if (rec.status === "failed" || rec.status === "timed_out") {
          failedStages.push(rec.name);
        }
      }
    }
  }

  const status = payload.status;
  if (status === "passed") {
    return { outcome: "passed", failedStages, passedStages };
  }
  if (status === "failed" || status === "timed_out") {
    return { outcome: "failed", failedStages, passedStages };
  }
  if (status === "not_run") {
    const missing = payload.missing;
    const noStages = payload.stages === undefined || stages.length === 0;
    const noMissing = missing === undefined || (Array.isArray(missing) && missing.length === 0);
    return {
      outcome: noStages && noMissing ? "passed" : "unknown",
      failedStages,
      passedStages,
    };
  }
  return { outcome: "unknown", failedStages, passedStages };
}

export function verifyDetails(toolName: string, resultText: string): VerifyDetails {
  const obj = parseVerifyJson(resultText);
  if (!obj) {
    return { outcome: "unknown", failedStages: [], passedStages: [] };
  }

  if (toolName === "run_checks") {
    return classifyChecksPayload(obj);
  }

  if (toolName === "apply_and_verify") {
    const verification = obj.verification;
    if (!verification || typeof verification !== "object" || Array.isArray(verification)) {
      return { outcome: "unknown", failedStages: [], passedStages: [] };
    }
    return classifyChecksPayload(verification as Record<string, unknown>);
  }

  if (toolName === "run_tests") {
    if (obj.status !== "done") {
      return { outcome: "unknown", failedStages: [], passedStages: [] };
    }
    if (obj.timedOut === true) {
      return { outcome: "failed", failedStages: ["test"], passedStages: [] };
    }
    if (typeof obj.success === "boolean") {
      return obj.success
        ? { outcome: "passed", failedStages: [], passedStages: ["test"] }
        : { outcome: "failed", failedStages: ["test"], passedStages: [] };
    }
    if (typeof obj.exitCode === "number") {
      return obj.exitCode === 0
        ? { outcome: "passed", failedStages: [], passedStages: ["test"] }
        : { outcome: "failed", failedStages: ["test"], passedStages: [] };
    }
  }

  return { outcome: "unknown", failedStages: [], passedStages: [] };
}

/**
 * Classifies the JSON output of verification tools (`run_checks`, `apply_and_verify`, `run_tests`).
 */
export function verifyOutcome(toolName: string, resultText: string): VerifyOutcome {
  return verifyDetails(toolName, resultText).outcome;
}
