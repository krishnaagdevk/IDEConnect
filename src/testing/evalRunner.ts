/**
 * Runs the built-in agent on each task in evals/suite and scores it with the task's check.mjs.
 * Must run under registerVscodeStub.mjs (see `npm run eval`), which stands in for VS Code.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type * as vscode from "vscode";
import { runAgent } from "../agent/agentLoop.js";
import { createAgentProvider, type AgentProviderId } from "../agent/createProvider.js";
import { buildAgentSystemPrompt } from "../agent/systemPrompt.js";
import { McpToolBridge } from "../agent/toolBridge.js";
import type { LlmProvider } from "../agent/types.js";
import { AppServices } from "../core/appServices.js";
import { Logger } from "../logger.js";
import { PermissionManager } from "../security/permissionManager.js";
import {
  Uri,
  createMockExtensionContext,
  resetVscodeTestState,
  setTestConfig,
  workspace,
} from "./vscodeStub.js";

export const SUITE_DIR = path.resolve(process.cwd(), "evals", "suite");

export interface EvalResult {
  task: string;
  passed: boolean;
  reason: string;
  iterations: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  checkError?: string;
  error?: string;
}

export interface EvalOptions {
  provider: LlmProvider;
  /** Let the agent run any command on this machine. Off: only safe-listed commands run. */
  allowCommands?: boolean;
  timeoutMs?: number;
}

export function listTasks(filter = ""): string[] {
  return fs
    .readdirSync(SUITE_DIR)
    .filter((name) => name.includes(filter))
    .sort();
}

export function runCheck(task: string, dir: string): { passed: boolean; error?: string } {
  const res = spawnSync(process.execPath, [path.join(SUITE_DIR, task, "check.mjs")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 60_000,
  });
  return res.status === 0
    ? { passed: true }
    : { passed: false, error: (res.stderr || String(res.error ?? "check failed")).slice(0, 800) };
}

export async function runTask(task: string, options: EvalOptions): Promise<EvalResult> {
  const started = Date.now();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ideconnect-eval-${task}-`));
  const workspaceDir = path.join(root, "workspace");
  fs.cpSync(path.join(SUITE_DIR, task, "fixture"), workspaceDir, { recursive: true });

  const outcome = { reason: "error", iterations: 0, inputTokens: 0, outputTokens: 0 };
  let error: string | undefined;
  let services: AppServices | undefined;
  let bridge: McpToolBridge | undefined;
  try {
    resetVscodeTestState();
    PermissionManager.resetForTests();
    // Prompts have nobody to answer them here, so anything that would ask is denied.
    setTestConfig(
      "ideconnect",
      "autonomy",
      options.allowCommands ? "unrestricted" : "workspace-auto",
    );
    workspace.workspaceFolders = [{ uri: Uri.file(workspaceDir), name: task, index: 0 }];
    const context = createMockExtensionContext(path.join(root, "storage"));
    services = AppServices.create(context as unknown as vscode.ExtensionContext);
    await services.bindWorkspace(
      workspace.workspaceFolders as unknown as readonly vscode.WorkspaceFolder[],
    );
    if (!services.workspace) {
      throw new Error("Could not open the task folder.");
    }
    const log = new Logger({ appendLine() {}, show() {}, dispose() {} });
    bridge = new McpToolBridge({
      services,
      workspace: services.workspace,
      log,
      permissions: new PermissionManager(
        log,
        () => "IDEConnect Agent",
        services.toolPermissions,
        services.sessionApprovals,
      ),
    });
    const run = await runAgent({
      provider: options.provider,
      tools: bridge,
      task: fs.readFileSync(path.join(SUITE_DIR, task, "task.md"), "utf8"),
      systemPrompt: buildAgentSystemPrompt({}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 300_000),
    });
    outcome.reason = run.reason;
    outcome.iterations = run.iterations;
    outcome.inputTokens = run.totalUsage.inputTokens;
    outcome.outputTokens = run.totalUsage.outputTokens;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    await bridge?.close();
    services?.processes?.disposeAll();
  }

  const check = runCheck(task, workspaceDir);
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // a stray process may still hold the temp folder on Windows
  }
  return {
    task,
    passed: check.passed,
    ...outcome,
    durationMs: Date.now() - started,
    checkError: check.error,
    error,
  };
}

const KEY_VARS: Record<AgentProviderId, string> = {
  gemini: "GEMINI_API_KEY",
  claude: "ANTHROPIC_API_KEY",
  "openai-compatible": "OPENAI_API_KEY",
  kimi: "MOONSHOT_API_KEY",
};

async function main(argv: string[]): Promise<void> {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const tasks = listTasks(value("--filter"));
  if (argv.includes("--list")) {
    console.log(tasks.join("\n"));
    return;
  }

  const provider = (value("--provider") ?? "gemini") as AgentProviderId;
  if (!(provider in KEY_VARS)) {
    throw new Error(`Unknown provider "${provider}". Use: ${Object.keys(KEY_VARS).join(", ")}.`);
  }
  const apiKey = process.env[KEY_VARS[provider]] ?? "";
  const baseUrl = value("--base-url");
  // A custom endpoint (for example Ollama) may need no key.
  if (!apiKey && !(provider === "openai-compatible" && baseUrl)) {
    throw new Error(`Set ${KEY_VARS[provider]} first.`);
  }
  const model = value("--model");

  const results: EvalResult[] = [];
  for (const task of tasks) {
    const result = await runTask(task, {
      provider: createAgentProvider({ provider, apiKey, model, baseUrl }),
      allowCommands: argv.includes("--allow-commands"),
    });
    results.push(result);
    console.log(
      `${result.passed ? "PASS" : "FAIL"}  ${task}  (${result.reason}, ${result.iterations} steps, ` +
        `${result.inputTokens + result.outputTokens} tokens)${result.error ? `  ${result.error}` : ""}`,
    );
  }

  const outDir = path.resolve(process.cwd(), "evals", "results");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `eval-${Date.now()}.json`);
  fs.writeFileSync(
    outFile,
    JSON.stringify({ provider, model: model ?? "(default)", results }, null, 2),
  );
  console.log(`${results.filter((r) => r.passed).length}/${results.length} passed. ${outFile}`);
}

if (process.argv[1] && path.basename(process.argv[1]) === "evalRunner.ts") {
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
