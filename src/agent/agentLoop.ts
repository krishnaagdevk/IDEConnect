import {
  closeHistory,
  compactMessages,
  estimateMessagesTokens,
  splitTrimmedHistory,
  summariseTurns,
} from "./compaction.js";
import { withProviderRetry } from "./retry.js";
import type { AgentToolExecutor } from "./toolBridge.js";
import type { LlmMessage, LlmProvider, LlmToolCall, LlmToolSpec, LlmUsage } from "./types.js";
import { isDocOnlyPath, verifyDetails } from "./verification.js";

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; call: LlmToolCall }
  | { type: "tool_end"; call: LlmToolCall; result: string; isError: boolean; durationMs: number }
  | { type: "usage"; totalUsage: LlmUsage; contextTokens?: number; contextWindowTokens?: number }
  | { type: "rate_limit"; message: string; delayMs: number }
  | { type: "text_reset"; discarded: number }
  | { type: "todos"; todos: string[] }
  | {
      type: "done";
      finalText: string;
      iterations: number;
      reason:
        | "stop"
        | "max_iterations"
        | "token_budget"
        | "stuck"
        | "repair_limit"
        | "unverified"
        | "checks_denied"
        | "aborted";
    };

export interface AgentRunLimits {
  maxIterations?: number;
  tokenBudget?: number;
  contextWindowTokens?: number;
  /** Cap on one reply's length. Left out, the provider's own default applies. */
  maxOutputTokens?: number;
}

export interface RunAgentOptions {
  provider: LlmProvider;
  tools: AgentToolExecutor;
  task: string;
  systemPrompt?: string;
  mode?: "plan" | "act";
  signal: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  askUser?: (req: { question: string; options: string[] }, signal: AbortSignal) => Promise<string>;
  drainQueuedMessages?: () => string[];
  limits?: AgentRunLimits;
  /** Earlier turns, no system message. Updated in place when the run ends, including on error. */
  history?: LlmMessage[];
}

export const PLAN_ALLOWED_TOOLS = new Set([
  "start_session",
  "read_file",
  "read_files",
  "search_file",
  "glob_files",
  "list_directory",
  "get_repo_map",
  "git_status",
  "git_diff",
  "git_log",
  "git_show",
  "git_blame",
  "git_branch",
  "get_diagnostics",
  "lsp_document_symbols",
  "lsp_go_to_definition",
  "lsp_find_references",
  "lsp_hover",
  "lsp_workspace_symbols",
  "get_project_context",
  "get_workspace_info",
  "get_environment",
  "agent_todos",
  "ask_user",
]);

const MUTATING_TOOLS = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "apply_and_verify",
  "create_file",
  "delete_file",
  "move_file",
  "copy_file",
  "create_directory",
  "delete_directory",
  "insert_lines",
  "replace_range",
  "replace_symbol",
  "lsp_rename",
  "format_file",
  "restore_file_version",
]);

const VERIFY_TOOLS = new Set(["run_checks", "run_tests"]);

const AGENT_TODOS_SPEC: LlmToolSpec = {
  name: "agent_todos",
  description:
    "Manage in-memory todo checklist for the current agent run (action: 'set' | 'list').",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["set", "list"] },
      items: { type: "array", items: { type: "string" } },
    },
    required: ["action"],
  },
};

const ASK_USER_SPEC: LlmToolSpec = {
  name: "ask_user",
  description: "Ask the user a clarifying question with up to four short options.",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string" },
      options: { type: "array", items: { type: "string" }, maxItems: 4 },
    },
    required: ["question"],
  },
};

interface AgentRunResult {
  finalText: string;
  iterations: number;
  totalUsage: LlmUsage;
  reason: string;
}

export async function runAgent(options: RunAgentOptions): Promise<AgentRunResult> {
  const contextWindow = options.limits?.contextWindowTokens ?? 128_000;
  const messages: LlmMessage[] = [];
  if (options.systemPrompt) {
    messages.push({ role: "system", content: options.systemPrompt });
  }
  const { dropped, kept } = splitTrimmedHistory(options.history ?? [], contextWindow);
  const summaryUsage: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  if (dropped.length > 0) {
    const summary = await summariseTurns(options.provider, dropped, options.signal, (u) => {
      summaryUsage.inputTokens += u.inputTokens;
      summaryUsage.outputTokens += u.outputTokens;
    });
    if (summary) {
      messages.push({
        role: "user",
        content: `Summary of the earlier part of this conversation:\n${summary}`,
      });
    }
  }
  messages.push(...kept);
  messages.push({ role: "user", content: options.task });
  try {
    return await runLoop(options, messages, summaryUsage);
  } finally {
    options.history?.splice(0, options.history.length, ...closeHistory(messages));
  }
}

async function runLoop(
  options: RunAgentOptions,
  messages: LlmMessage[],
  initialUsage: LlmUsage = { inputTokens: 0, outputTokens: 0 },
): Promise<AgentRunResult> {
  const maxIterations = options.limits?.maxIterations ?? 40;
  const tokenBudget = options.limits?.tokenBudget ?? 500_000;
  const contextWindow = options.limits?.contextWindowTokens ?? 128_000;

  const baseTools = await options.tools.listTools();
  const allTools: LlmToolSpec[] = [...baseTools, AGENT_TODOS_SPEC, ASK_USER_SPEC];
  const isPlan = options.mode === "plan";
  const visibleTools = isPlan ? allTools.filter((t) => PLAN_ALLOWED_TOOLS.has(t.name)) : allTools;
  const toolMap = new Map(allTools.map((t) => [t.name, t]));
  const validToolNames = [...(isPlan ? visibleTools.map((t) => t.name) : toolMap.keys())];

  const todos: string[] = [];

  const totalUsage: LlmUsage = { ...initialUsage };
  if (totalUsage.inputTokens > 0 || totalUsage.outputTokens > 0) {
    options.onEvent?.({
      type: "usage",
      totalUsage: { ...totalUsage },
      contextTokens: estimateMessagesTokens(messages),
      contextWindowTokens: contextWindow,
    });
  }
  let consecutiveRepairs = 0;
  let lastCallSig = "";
  let repeatCount = 0;
  let stuckWarned = false;
  let verifyState: "verified" | "needs_verify" | "failed_verify" = "verified";
  let verifyNudges = 0;
  let lengthNudges = 0;
  const failedChecks = new Set<string>();
  const mutatedPaths = new Set<string>();
  let hasUnknownMutation = false;
  let checksDenied = false;
  let finalText = "";

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    if (options.signal.aborted) {
      options.onEvent?.({ type: "done", finalText, iterations: iteration - 1, reason: "aborted" });
      return { finalText, iterations: iteration - 1, totalUsage, reason: "aborted" };
    }

    const compacted = compactMessages(messages, contextWindow);
    if (compacted !== messages) {
      messages.splice(0, messages.length, ...compacted);
    }

    const queued = options.drainQueuedMessages?.() ?? [];
    for (const q of queued) {
      if (q.trim()) {
        messages.push({ role: "user", content: q.trim() });
      }
    }

    let turnText = "";
    let finishReason: "stop" | "tool_calls" | "length" | "error" | undefined;
    const turnCalls: LlmToolCall[] = [];

    await withProviderRetry(
      async () => {
        turnText = "";
        turnCalls.length = 0;
        finishReason = undefined;
        for await (const chunk of options.provider.streamChat(messages, visibleTools, {
          signal: options.signal,
          maxTokens: options.limits?.maxOutputTokens,
        })) {
          if (chunk.type === "text") {
            turnText += chunk.delta;
            options.onEvent?.({ type: "text", delta: chunk.delta });
          } else if (chunk.type === "tool_call") {
            turnCalls.push(chunk.call);
          } else if (chunk.type === "usage") {
            totalUsage.inputTokens += chunk.usage.inputTokens;
            totalUsage.outputTokens += chunk.usage.outputTokens;
            options.onEvent?.({
              type: "usage",
              totalUsage: { ...totalUsage },
              contextTokens: estimateMessagesTokens(messages),
              contextWindowTokens: contextWindow,
            });
          } else if (chunk.type === "done") {
            finishReason = chunk.finishReason;
          }
        }
      },
      {
        signal: options.signal,
        onRetry: (_attempt, delayMs) => {
          if (turnText.length > 0) {
            options.onEvent?.({ type: "text_reset", discarded: turnText.length });
          }
          options.onEvent?.({
            type: "rate_limit",
            message: `Rate limited, waiting ${Math.ceil(delayMs / 1000)}s…`,
            delayMs,
          });
        },
      },
    );

    if (totalUsage.inputTokens + totalUsage.outputTokens > tokenBudget) {
      finalText = turnText;
      messages.push({ role: "assistant", content: turnText });
      options.onEvent?.({ type: "done", finalText, iterations: iteration, reason: "token_budget" });
      return { finalText, iterations: iteration, totalUsage, reason: "token_budget" };
    }

    if (turnCalls.length === 0 && finishReason === "length" && lengthNudges < 2) {
      // The reply hit the output limit mid-sentence: let the model carry on instead of ending.
      lengthNudges++;
      messages.push({ role: "assistant", content: turnText });
      messages.push({
        role: "user",
        content: "Your reply was cut off by the length limit. Continue, in smaller steps.",
      });
      continue;
    }

    if (turnCalls.length === 0) {
      if (!isPlan && verifyState !== "verified") {
        const docsOnly =
          verifyState === "needs_verify" &&
          !hasUnknownMutation &&
          mutatedPaths.size > 0 &&
          [...mutatedPaths].every(isDocOnlyPath);
        if (!docsOnly) {
          messages.push({ role: "assistant", content: turnText });
          if (verifyNudges >= 3) {
            finalText = turnText;
            options.onEvent?.({
              type: "done",
              finalText,
              iterations: iteration,
              reason: "unverified",
            });
            return { finalText, iterations: iteration, totalUsage, reason: "unverified" };
          }
          verifyNudges++;
          const nudgeText =
            verifyState === "failed_verify"
              ? "Your last checks failed. Fix the problem and rerun run_checks before finishing."
              : "You edited files without running checks. Run run_checks to verify your changes before finishing.";
          messages.push({ role: "user", content: nudgeText });
          continue;
        }
      }
      finalText = turnText;
      messages.push({ role: "assistant", content: turnText });
      options.onEvent?.({ type: "done", finalText, iterations: iteration, reason: "stop" });
      return { finalText, iterations: iteration, totalUsage, reason: "stop" };
    }

    messages.push({ role: "assistant", content: turnText, toolCalls: turnCalls });

    // Check stuck detection
    const sig = turnCalls.map((c) => `${c.name}:${JSON.stringify(c.arguments)}`).join("|");
    if (sig === lastCallSig) {
      repeatCount++;
    } else {
      lastCallSig = sig;
      repeatCount = 1;
    }
    if (repeatCount >= 3) {
      if (stuckWarned) {
        options.onEvent?.({ type: "done", finalText, iterations: iteration, reason: "stuck" });
        return { finalText, iterations: iteration, totalUsage, reason: "stuck" };
      }
      stuckWarned = true;
      for (const call of turnCalls) {
        messages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content:
            "You are repeating yourself with identical tool arguments. Try a different approach or conclude.",
        });
      }
      continue;
    }

    const executeOne = async (call: LlmToolCall): Promise<LlmMessage> => {
      options.onEvent?.({ type: "tool_start", call });
      const started = Date.now();
      if (call.name === "agent_todos") {
        const action = String(call.arguments.action ?? "list");
        if (action === "set" && Array.isArray(call.arguments.items)) {
          todos.length = 0;
          todos.push(...call.arguments.items.map(String));
          options.onEvent?.({ type: "todos", todos: [...todos] });
        }
        const out = JSON.stringify({ todos });
        options.onEvent?.({
          type: "tool_end",
          call,
          result: out,
          isError: false,
          durationMs: Date.now() - started,
        });
        return { role: "tool", toolCallId: call.id, toolName: call.name, content: out };
      }

      if (call.name === "ask_user") {
        const question = String(call.arguments.question ?? "").trim() || "Please clarify:";
        const opts = Array.isArray(call.arguments.options)
          ? call.arguments.options.map(String).slice(0, 4)
          : [];
        const answer = options.askUser
          ? await options.askUser({ question, options: opts }, options.signal)
          : "no user available";
        options.onEvent?.({
          type: "tool_end",
          call,
          result: answer,
          isError: false,
          durationMs: Date.now() - started,
        });
        return { role: "tool", toolCallId: call.id, toolName: call.name, content: answer };
      }

      if (isPlan && !PLAN_ALLOWED_TOOLS.has(call.name)) {
        const errText =
          "Plan mode: only read tools are available. Describe the change in your plan instead.";
        options.onEvent?.({
          type: "tool_end",
          call,
          result: errText,
          isError: true,
          durationMs: Date.now() - started,
        });
        return { role: "tool", toolCallId: call.id, toolName: call.name, content: errText };
      }

      if (call.invalidArguments) {
        consecutiveRepairs++;
        const errText = `Arguments for '${call.name}' were ${call.invalidArguments}. The reply was probably cut off by the length limit: send a smaller edit, or split it into several calls.`;
        options.onEvent?.({
          type: "tool_end",
          call,
          result: errText,
          isError: true,
          durationMs: Date.now() - started,
        });
        return { role: "tool", toolCallId: call.id, toolName: call.name, content: errText };
      }

      if (!toolMap.has(call.name)) {
        consecutiveRepairs++;
        const errText = `Unknown tool '${call.name}'. Valid tools: ${validToolNames.join(", ")}`;
        options.onEvent?.({
          type: "tool_end",
          call,
          result: errText,
          isError: true,
          durationMs: Date.now() - started,
        });
        return { role: "tool", toolCallId: call.id, toolName: call.name, content: errText };
      }

      const beforeGitStatus =
        call.name === "run_command" && toolMap.has("git_status")
          ? await options.tools.callTool("git_status", {}, options.signal).catch(() => undefined)
          : undefined;

      const res = await options.tools.callTool(call.name, call.arguments, options.signal);
      if (res.isError && /INVALID_ARGUMENT|schema/i.test(res.text)) {
        consecutiveRepairs++;
      } else {
        consecutiveRepairs = 0;
      }

      let modelContent = res.text;
      if (
        res.isError &&
        (VERIFY_TOOLS.has(call.name) || call.name === "apply_and_verify") &&
        /USER_PERMISSION_DENIED|denied by the user|permission denied/i.test(res.text)
      ) {
        checksDenied = true;
      } else if (!res.isError) {
        if (call.name === "run_command") {
          const afterGitStatus = toolMap.has("git_status")
            ? await options.tools.callTool("git_status", {}, options.signal).catch(() => undefined)
            : undefined;
          const changed =
            !beforeGitStatus ||
            !afterGitStatus ||
            beforeGitStatus.isError ||
            afterGitStatus.isError ||
            beforeGitStatus.text !== afterGitStatus.text;
          if (changed) {
            verifyState = "needs_verify";
            hasUnknownMutation = true;
          }
        }
        if (MUTATING_TOOLS.has(call.name)) {
          verifyState = "needs_verify";
          const rawPath = call.arguments.path ?? call.arguments.file;
          if (typeof rawPath === "string" && call.name !== "apply_patch") {
            mutatedPaths.add(rawPath);
          } else {
            hasUnknownMutation = true;
          }
        }
        if (VERIFY_TOOLS.has(call.name) || call.name === "apply_and_verify") {
          const details = verifyDetails(call.name, res.text);
          const isPartialRunChecks =
            call.name === "run_checks" &&
            ((Array.isArray(call.arguments.which) && call.arguments.which.length > 0) ||
              call.arguments.only === "failed");
          const isPartialTool = isPartialRunChecks || call.name === "run_tests";
          if (details.outcome === "passed") {
            for (const s of details.passedStages) {
              failedChecks.delete(s);
            }
            if (verifyState === "failed_verify") {
              if (!isPartialRunChecks || failedChecks.size === 0) {
                verifyState = "verified";
                failedChecks.clear();
              } else {
                modelContent += `\n[Remaining failed checks must still pass: ${[...failedChecks].join(", ")}.]`;
              }
            } else if (!isPartialTool) {
              verifyState = "verified";
              failedChecks.clear();
            } else {
              modelContent +=
                "\n[Partial check passed, but a full run_checks is required before finishing.]";
            }
          } else if (details.outcome === "failed") {
            verifyState = "failed_verify";
            for (const s of details.failedStages) {
              failedChecks.add(s);
            }
          } else if (verifyState !== "verified") {
            modelContent +=
              "\n[Verification status is unknown or still running; wait for the job to finish or rerun run_checks.]";
          }
        }
      }

      options.onEvent?.({
        type: "tool_end",
        call,
        result: res.text,
        isError: res.isError,
        durationMs: Date.now() - started,
      });
      return { role: "tool", toolCallId: call.id, toolName: call.name, content: modelContent };
    };

    const allReadOnly = turnCalls.every((c) => toolMap.get(c.name)?.readOnly);
    if (allReadOnly && turnCalls.length > 1) {
      messages.push(...(await Promise.all(turnCalls.map(executeOne))));
    } else {
      // Push as each finishes, so an abort keeps the results already produced.
      for (const call of turnCalls) {
        messages.push(await executeOne(call));
      }
    }

    if (checksDenied) {
      finalText = turnText || "Stopped: checks were not allowed by the user.";
      options.onEvent?.({
        type: "done",
        finalText,
        iterations: iteration,
        reason: "checks_denied",
      });
      return { finalText, iterations: iteration, totalUsage, reason: "checks_denied" };
    }

    if (consecutiveRepairs >= 3) {
      options.onEvent?.({ type: "done", finalText, iterations: iteration, reason: "repair_limit" });
      return { finalText, iterations: iteration, totalUsage, reason: "repair_limit" };
    }
  }

  options.onEvent?.({
    type: "done",
    finalText,
    iterations: maxIterations,
    reason: "max_iterations",
  });
  return { finalText, iterations: maxIterations, totalUsage, reason: "max_iterations" };
}
