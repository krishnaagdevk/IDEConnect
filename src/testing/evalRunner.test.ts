import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FakeLlmProvider } from "../agent/providers/fake.js";
import { SUITE_DIR, listTasks, runCheck, runTask } from "./evalRunner.js";

describe("eval suite", () => {
  it("fails every untouched fixture and passes every reference solution", () => {
    const tasks = listTasks();
    assert.equal(tasks.length, 7);
    for (const task of tasks) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-check-"));
      try {
        fs.cpSync(path.join(SUITE_DIR, task, "fixture"), dir, { recursive: true });
        assert.equal(runCheck(task, dir).passed, false, `${task} passes before any work`);
        fs.cpSync(path.join(SUITE_DIR, task, "solution"), dir, { recursive: true });
        const solved = runCheck(task, dir);
        assert.equal(solved.passed, true, `${task}: ${solved.error}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("lets the agent edit the task copy through the real tools, then scores it", async () => {
    const solved = fs.readFileSync(
      path.join(SUITE_DIR, "07-update-config", "solution", "config.json"),
      "utf8",
    );
    const call = (id: string, name: string, args: Record<string, unknown>) => [
      { type: "tool_call" as const, call: { id, name, arguments: args } },
      { type: "done" as const, finishReason: "tool_calls" as const },
    ];
    const provider = new FakeLlmProvider([
      call("1", "read_file", { path: "config.json" }),
      call("2", "write_file", { path: "config.json", content: solved }),
    ]);

    const result = await runTask("07-update-config", { provider });

    assert.equal(result.error, undefined);
    assert.equal(result.passed, true, result.checkError);
  });

  it("reports a failure when the agent changes nothing", async () => {
    const result = await runTask("07-update-config", { provider: new FakeLlmProvider([]) });
    assert.equal(result.passed, false);
  });
});
