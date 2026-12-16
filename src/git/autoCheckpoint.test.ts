import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ensureAutoCheckpoint, resetAutoCheckpointsForTests } from "./autoCheckpoint.js";
import { listCheckpoints } from "./checkpoint.js";

describe("ensureAutoCheckpoint", () => {
  it("creates one checkpoint per chatId in a git repo and skips non-git folders", async () => {
    resetAutoCheckpointsForTests();
    const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-autockpt-git-"));
    const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-autockpt-nogit-"));
    try {
      execFileSync("git", ["init"], { cwd: gitDir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: gitDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: gitDir });
      fs.writeFileSync(path.join(gitDir, "a.txt"), "hello\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: gitDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: gitDir });

      await ensureAutoCheckpoint(gitDir, "chat-1", { timeoutMs: 10_000 });
      await ensureAutoCheckpoint(gitDir, "chat-1", { timeoutMs: 10_000 });
      let list = await listCheckpoints(gitDir, 10);
      assert.equal(list.length, 1);
      assert.match(list[0].label, /^auto-/);

      await ensureAutoCheckpoint(gitDir, "chat-2", { timeoutMs: 10_000 });
      list = await listCheckpoints(gitDir, 10);
      assert.equal(list.length, 2);

      // Non-git folder skips silently
      await ensureAutoCheckpoint(nonGitDir, "chat-1");
    } finally {
      resetAutoCheckpointsForTests();
      try {
        fs.rmSync(gitDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // ignore transient Windows git lock on temp dir cleanup
      }
      fs.rmSync(nonGitDir, { recursive: true, force: true });
    }
  });

  it("never delays the edit beyond timeoutMs", async () => {
    resetAutoCheckpointsForTests();
    const started = Date.now();
    await ensureAutoCheckpoint(process.cwd(), "chat-slow", {
      timeoutMs: 50,
      createFn: () => new Promise(() => {}),
    });
    assert.ok(Date.now() - started < 500);
  });
});
