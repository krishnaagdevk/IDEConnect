import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FakeLlmProvider } from "../agent/providers/fake.js";
import { resetVscodeTestState, scriptPromptAnswers, setTestConfig } from "../testing/vscodeStub.js";
import { exitCodeForReason, parseCliArgs, resolveCliApiKey } from "./args.js";
import { runCli } from "./runner.js";
import { SymbolKind, createPromptHandler, workspace as shimWorkspace } from "./vscodeShim.js";

describe("CLI args and key resolution", () => {
  it("parses flags and task text, and rejects --api-key", () => {
    const parsed = parseCliArgs([
      "--provider",
      "claude",
      "--model",
      "claude-sonnet-4-20250514",
      "--cwd",
      "/tmp/proj",
      "--plan",
      "--yes",
      "--max-iterations",
      "12",
      "--json",
      "fix",
      "the",
      "test",
    ]);
    assert.equal(parsed.provider, "claude");
    assert.equal(parsed.model, "claude-sonnet-4-20250514");
    assert.equal(parsed.cwd, "/tmp/proj");
    assert.equal(parsed.plan, true);
    assert.equal(parsed.yes, true);
    assert.equal(parsed.maxIterations, 12);
    assert.equal(parsed.json, true);
    assert.equal(parsed.task, "fix the test");

    assert.throws(() => parseCliArgs(["--api-key", "secret", "hi"]), /environment/i);

    const cont = parseCliArgs(["--allow-checks", "--continue", "next step"]);
    assert.equal(cont.allowChecks, true);
    assert.equal(cont.continueLast, true);
    assert.equal(cont.task, "next step");
  });

  it("refuses to start without an env API key (except openai-compatible with --base-url)", () => {
    assert.throws(() => resolveCliApiKey("gemini", {}, undefined), /GEMINI_API_KEY/);
    assert.throws(() => resolveCliApiKey("claude", {}, undefined), /ANTHROPIC_API_KEY/);
    assert.throws(() => resolveCliApiKey("kimi", {}, undefined), /MOONSHOT_API_KEY/);
    assert.throws(() => resolveCliApiKey("openai-compatible", {}, undefined), /OPENAI_API_KEY/);
    assert.equal(resolveCliApiKey("openai-compatible", {}, "http://localhost:11434/v1"), "");
    assert.equal(resolveCliApiKey("gemini", { GEMINI_API_KEY: "g-key" }, undefined), "g-key");
  });

  it("maps agent stop reasons to exit codes", () => {
    assert.equal(exitCodeForReason("stop"), 0);
    assert.equal(exitCodeForReason("unverified"), 1);
    assert.equal(exitCodeForReason("stuck"), 1);
    assert.equal(exitCodeForReason("repair_limit"), 1);
    assert.equal(exitCodeForReason("aborted"), 1);
  });

  it("shim exports SymbolKind and applyEdit returns false", async () => {
    assert.equal(typeof SymbolKind.Function, "number");
    assert.equal(await shimWorkspace.applyEdit(), false);
  });
});

describe("CLI prompt handler", () => {
  it("denies prompts in non-interactive mode when --yes is false", async () => {
    const messages: string[] = [];
    const handler = createPromptHandler({
      yes: false,
      isTTY: false,
      writeErr: (s) => messages.push(s),
    });
    const ans = await handler({
      message: "Run npm test?",
      modal: true,
      items: ["Allow", "Deny"],
    });
    assert.equal(ans, undefined);
    assert.match(messages.join(""), /non-interactive/i);
  });

  it("auto-approves when --yes is true", async () => {
    const handler = createPromptHandler({
      yes: true,
      isTTY: false,
      writeErr: () => {},
    });
    const ans = await handler({
      message: "Run npm test?",
      modal: true,
      items: ["Allow", "Deny"],
    });
    assert.equal(ans, "Allow");
  });
});

describe("CLI end-to-end runner", () => {
  it("edits a file in a temporary workspace using a fake provider and returns 0", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-cli-e2e-"));
    try {
      resetVscodeTestState();
      setTestConfig("ideconnect", "autonomy", "workspace-auto");
      scriptPromptAnswers("Allow");
      fs.writeFileSync(path.join(dir, "hello.txt"), "old\n", "utf8");
      const provider = new FakeLlmProvider([
        [
          {
            type: "tool_call",
            call: { id: "1", name: "read_file", arguments: { path: "hello.txt" } },
          },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          {
            type: "tool_call",
            call: {
              id: "2",
              name: "write_file",
              arguments: { path: "hello.txt", content: "new\n" },
            },
          },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          {
            type: "tool_call",
            call: { id: "3", name: "run_checks", arguments: {} },
          },
          { type: "done", finishReason: "tool_calls" },
        ],
        [
          { type: "text", delta: "Updated hello.txt" },
          { type: "done", finishReason: "stop" },
        ],
      ]);

      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(
        {
          provider: "openai-compatible",
          baseUrl: "http://localhost:11434/v1",
          cwd: dir,
          plan: false,
          yes: true,
          maxIterations: 10,
          json: false,
          task: "Update hello.txt",
        },
        {
          providerOverride: provider,
          env: {},
          writeOut: (s) => out.push(s),
          writeErr: (s) => err.push(s),
        },
      );
      assert.equal(code, 0, out.join("") + "\n" + err.join(""));
      assert.equal(fs.readFileSync(path.join(dir, "hello.txt"), "utf8"), "new\n");
      assert.match(out.join(""), /Updated hello\.txt/);
    } finally {
      resetVscodeTestState();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trusts detected check scripts with --allow-checks and resumes history with --continue", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-cli-cont-"));
    const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-cli-sess-"));
    try {
      resetVscodeTestState();
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "tmp", scripts: { test: 'node -e "process.exit(0)"' } }),
        "utf8",
      );
      const p1 = new FakeLlmProvider([
        [
          { type: "text", delta: "First reply" },
          { type: "done", finishReason: "stop" },
        ],
      ]);
      const code1 = await runCli(
        {
          provider: "openai-compatible",
          baseUrl: "http://localhost:11434/v1",
          cwd: dir,
          plan: false,
          yes: false,
          allowChecks: true,
          continueLast: false,
          maxIterations: 5,
          json: false,
          task: "Step one",
        },
        {
          providerOverride: p1,
          env: {},
          isTTY: false,
          sessionDir,
          writeOut: () => {},
          writeErr: () => {},
        },
      );
      assert.equal(code1, 0);

      const p2 = new FakeLlmProvider([
        [
          { type: "text", delta: "Second reply" },
          { type: "done", finishReason: "stop" },
        ],
      ]);
      const code2 = await runCli(
        {
          provider: "openai-compatible",
          baseUrl: "http://localhost:11434/v1",
          cwd: dir,
          plan: false,
          yes: false,
          allowChecks: true,
          continueLast: true,
          maxIterations: 5,
          json: false,
          task: "Step two",
        },
        {
          providerOverride: p2,
          env: {},
          isTTY: false,
          sessionDir,
          writeOut: () => {},
          writeErr: () => {},
        },
      );
      assert.equal(code2, 0);
      assert.ok(p2.recordedMessages[0].some((m) => m.content === "Step one"));
    } finally {
      resetVscodeTestState();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  });
});
