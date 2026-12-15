import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type * as vscode from "vscode";
import { runAgent } from "../agent/agentLoop.js";
import { createAgentProvider } from "../agent/createProvider.js";
import { buildAgentSystemPrompt, loadProjectInstructions } from "../agent/systemPrompt.js";
import { McpToolBridge } from "../agent/toolBridge.js";
import type { LlmProvider } from "../agent/types.js";
import { AppServices } from "../core/appServices.js";
import { Logger } from "../logger.js";
import { PermissionManager } from "../security/permissionManager.js";
import { exitCodeForReason, resolveCliApiKey, type CliArgs } from "./args.js";
import {
  Uri,
  createCliExtensionContext,
  createPromptHandler,
  setCliConfig,
  setCliPromptHandler,
  workspace,
} from "./vscodeShim.js";

export interface RunCliHooks {
  providerOverride?: LlmProvider;
  env?: Record<string, string | undefined>;
  isTTY?: boolean;
  writeOut?: (s: string) => void;
  writeErr?: (s: string) => void;
  signal?: AbortSignal;
}

export async function runCli(args: CliArgs, hooks: RunCliHooks = {}): Promise<number> {
  const writeOut = hooks.writeOut ?? ((s: string) => process.stdout.write(s));
  const writeErr = hooks.writeErr ?? ((s: string) => process.stderr.write(s));
  const env = hooks.env ?? process.env;
  const isTTY = hooks.isTTY ?? Boolean(process.stdin.isTTY);

  let apiKey = "";
  if (!hooks.providerOverride) {
    apiKey = resolveCliApiKey(args.provider, env, args.baseUrl);
  }

  if (args.yes) {
    writeErr(
      "Warning: --yes enabled; the agent can edit files and run commands without prompting.\n",
    );
  }

  const root = path.resolve(args.cwd);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Workspace directory does not exist: ${root}`);
  }

  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "ideconnect-cli-"));
  let services: AppServices | undefined;
  let bridge: McpToolBridge | undefined;

  const ac = new AbortController();
  const onExternalAbort = () => ac.abort();
  if (hooks.signal) {
    if (hooks.signal.aborted) {
      ac.abort();
    } else {
      hooks.signal.addEventListener("abort", onExternalAbort);
    }
  }

  try {
    setCliConfig("ideconnect", "autonomy", "workspace-auto");
    setCliPromptHandler(
      createPromptHandler({
        yes: args.yes,
        isTTY,
        writeErr,
      }),
    );

    workspace.workspaceFolders = [{ uri: Uri.file(root), name: path.basename(root), index: 0 }];
    const context = createCliExtensionContext(storageDir);
    services = AppServices.create(context as unknown as vscode.ExtensionContext);
    await services.bindWorkspace(
      workspace.workspaceFolders as unknown as readonly vscode.WorkspaceFolder[],
    );
    if (!services.workspace) {
      throw new Error(`Could not bind workspace: ${root}`);
    }

    const log = new Logger({ appendLine() {}, show() {}, dispose() {} });
    const permissions = new PermissionManager(
      log,
      () => "IDEConnect CLI",
      services.toolPermissions,
      services.sessionApprovals,
    );
    bridge = new McpToolBridge(
      {
        services,
        workspace: services.workspace,
        log,
        permissions,
      },
      "core",
    );

    const [instructions, gitBranch, gitStatus] = await Promise.all([
      loadProjectInstructions(services.security),
      services.git?.branch().catch(() => undefined),
      services.git?.status().catch(() => undefined),
    ]);

    const mode = args.plan ? "plan" : "act";
    const systemPrompt = buildAgentSystemPrompt({
      projectInstructions:
        instructions && instructions.text + (instructions.truncated ? "\n...(truncated)" : ""),
      gitBranch,
      gitStatus,
      mode,
    });

    const provider =
      hooks.providerOverride ??
      createAgentProvider({
        provider: args.provider,
        apiKey,
        model: args.model,
        baseUrl: args.baseUrl,
      });

    let lastWasText = false;
    const result = await runAgent({
      provider,
      tools: bridge,
      task: args.task,
      systemPrompt,
      mode,
      signal: ac.signal,
      limits: { maxIterations: args.maxIterations },
      onEvent: (ev) => {
        if (args.json) {
          writeOut(JSON.stringify(ev) + "\n");
          return;
        }
        if (ev.type === "text") {
          writeOut(ev.delta);
          lastWasText = true;
        } else if (ev.type === "tool_start") {
          if (lastWasText) {
            writeOut("\n");
            lastWasText = false;
          }
          writeOut(`[tool] ${ev.call.name} ${JSON.stringify(ev.call.arguments)}\n`);
        } else if (ev.type === "tool_end") {
          const firstLine = ev.result.split(/\r?\n/)[0]?.slice(0, 120) ?? "";
          writeOut(
            `[result] ${ev.call.name} (${ev.isError ? "error" : "ok"}, ${ev.durationMs}ms): ${firstLine}\n`,
          );
        } else if (ev.type === "rate_limit") {
          writeErr(`${ev.message}\n`);
        } else if (ev.type === "done") {
          if (lastWasText) {
            writeOut("\n");
            lastWasText = false;
          }
          if (ev.reason !== "stop") {
            writeErr(`Ended with reason: ${ev.reason}\n`);
          }
        }
      },
    });

    return exitCodeForReason(result.reason);
  } finally {
    hooks.signal?.removeEventListener("abort", onExternalAbort);
    setCliPromptHandler(undefined);
    await bridge?.close();
    services?.processes?.disposeAll();
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
}
