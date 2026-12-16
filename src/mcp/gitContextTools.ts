// Git and project-context tools, moved out of tools.ts (no behaviour change).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { IDEConnectError } from "../core/errors.js";
import {
  buildBudgetInfo,
  clampMaxChars,
  DEFAULT_DIFF_MAX_CHARS,
  sliceGitDiffByFiles,
} from "../core/budget.js";
import { isSensitivePath, normalizeRelativePath } from "../security/sensitivePathDetector.js";
import { getToolAnnotations } from "./toolDefinitions.js";
import { formatUnverifiedReminder } from "./unverifiedEdits.js";
import { gitProviderForRoot } from "../git/gitContextProvider.js";
import { gitForRoot, ok, okJson, runTool, type ToolHandlersContext } from "./tools.js";

export function registerGitTools(server: McpServer, ctx: ToolHandlersContext): void {
  server.registerTool(
    "git_status",
    {
      annotations: getToolAnnotations("git_status"),
      description: "Read-only git status for a workspace root (defaults to primary).",
      inputSchema: {
        root: z
          .string()
          .optional()
          .describe("Optional workspace folder name in multi-root workspaces"),
      },
    },
    async ({ root }) =>
      runTool(ctx, "git_status", root, async () => ok(await gitForRoot(ctx, root).status())),
  );

  server.registerTool(
    "git_branch",
    {
      annotations: getToolAnnotations("git_branch"),
      description: "Read-only current git branch metadata.",
      inputSchema: {
        root: z
          .string()
          .optional()
          .describe("Optional workspace folder name in multi-root workspaces"),
      },
    },
    async ({ root }) =>
      runTool(ctx, "git_branch", root, async () => ok(await gitForRoot(ctx, root).branch())),
  );

  server.registerTool(
    "git_diff",
    {
      annotations: getToolAnnotations("git_diff"),
      description: "Read-only bounded git diff. Sensitive paths require read approval.",
      inputSchema: {
        path: z.string().optional().describe("Optional workspace-relative path scope"),
        root: z
          .string()
          .optional()
          .describe("Optional workspace folder name in multi-root workspaces"),
        max_chars: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Max output chars (default 12000, cap 64000)"),
        offset: z.number().int().min(0).optional().describe("File/char offset for paging"),
      },
    },
    async ({ path: scope, root, max_chars, offset }) => {
      return runTool(ctx, "git_diff", scope, async () => {
        let includeSensitive = false;
        if (scope && isSensitivePath(normalizeRelativePath(scope))) {
          const decision = await ctx.permissions.requestReadPermission(
            normalizeRelativePath(scope),
            "git_diff",
          );
          if (decision === "deny") {
            throw new IDEConnectError("USER_PERMISSION_DENIED", "Diff denied by the user.");
          }
          includeSensitive = true;
        }
        const text = await gitForRoot(ctx, root).diff(scope, includeSensitive);
        const limitChars = clampMaxChars(max_chars, DEFAULT_DIFF_MAX_CHARS);
        const sliced = sliceGitDiffByFiles(text, offset ?? 0, limitChars);
        if (!sliced.truncated) {
          return ok(sliced.text);
        }
        const budgetInfo = buildBudgetInfo({
          usedChars: sliced.text.length,
          limitChars,
          truncated: true,
          ...(sliced.nextOffset !== undefined
            ? {
                next: {
                  ...(scope ? { path: scope } : {}),
                  ...(root ? { root } : {}),
                  offset: sliced.nextOffset,
                  max_chars: limitChars,
                },
              }
            : {}),
        });
        return ok(`${sliced.text}\n\n${JSON.stringify({ budget: budgetInfo })}`);
      });
    },
  );

  server.registerTool(
    "git_blame",
    {
      annotations: getToolAnnotations("git_blame"),
      description:
        "Show line-by-line git blame (commit, author, date) for a workspace file (max 200 lines).",
      inputSchema: {
        path: z.string().describe("Workspace-relative file path"),
        start_line: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("1-based start line (default 1)"),
        end_line: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("1-based end line (max start_line + 199)"),
      },
    },
    async ({ path: filePath, start_line, end_line }) => {
      return runTool(ctx, "git_blame", filePath, async () => {
        const resolved = await ctx.services.security.validateRead(filePath);
        const classification = ctx.services.security.classify(resolved.displayPath);
        if (classification.requiresReadPrompt) {
          const decision = await ctx.permissions.requestReadPermission(
            resolved.displayPath,
            "git_blame",
          );
          if (decision === "deny") {
            throw new IDEConnectError("USER_PERMISSION_DENIED", "Blame denied by the user.");
          }
        }
        const git = gitProviderForRoot(resolved.fs.root);
        return ok(await git.blame(resolved.relativePath, start_line, end_line));
      });
    },
  );
}

export function registerContextTools(server: McpServer, ctx: ToolHandlersContext): void {
  server.registerTool(
    "get_project_context",
    {
      annotations: getToolAnnotations("get_project_context"),
      description: "Get project context.",
      inputSchema: {
        query: z.string().optional(),
        tags: z.array(z.string()).optional(),
        section: z.enum(["summary", "decisions", "todos", "issues", "files", "history"]).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ query, tags, section, limit }) =>
      runTool(ctx, "get_project_context", undefined, async () => {
        const result = await ctx.services.context.queryContext({ query, tags, section, limit });
        return okJson(result);
      }),
  );

  server.registerTool(
    "update_project_context",
    {
      annotations: getToolAnnotations("update_project_context"),
      description:
        "Update project context: currentObjective = goal, activeTask = current step, todos, todos_done = finished items (exact text).",
      inputSchema: {
        expected_revision: z.number().int().optional(),
        projectSummary: z.string().optional(),
        currentObjective: z.string().optional(),
        activeTask: z.string().optional(),
        taskStatus: z.enum(["pending", "in_progress", "done"]).optional(),
        importantFiles: z
          .array(
            z.object({
              path: z.string(),
              purpose: z.string().optional(),
              importance: z.string().optional(),
            }),
          )
          .optional(),
        knownIssues: z.array(z.string()).optional(),
        todos: z.array(z.string()).optional(),
        todos_add: z.array(z.string()).optional(),
        todos_done: z.array(z.string()).optional(),
        architectureNotes: z.string().optional(),
        conventions: z.string().optional(),
        handoff: z
          .object({
            done: z.array(z.string()),
            next_step: z.string(),
            open_questions: z.array(z.string()).optional(),
            checkpoint_id: z.string().optional(),
            verified: z.boolean(),
          })
          .optional(),
      },
    },
    async ({ expected_revision, todos_add, todos_done, handoff, ...patch }) =>
      runTool(ctx, "update_project_context", undefined, async () => {
        const clientLabel = ctx.getClientLabel();
        const updated = await ctx.services.context.updateContext(
          {
            ...patch,
            todosAdd: todos_add,
            todosDone: todos_done,
            expectedRevision: expected_revision,
            ...(handoff
              ? {
                  handoff: {
                    done: handoff.done,
                    next_step: handoff.next_step,
                    open_questions: handoff.open_questions ?? [],
                    checkpoint_id: handoff.checkpoint_id,
                    verified: handoff.verified,
                    updatedAt: new Date().toISOString(),
                    updatedBy: clientLabel,
                  },
                }
              : {}),
          },
          clientLabel,
        );
        let warning: string | undefined;
        if (patch.taskStatus === "done") {
          const check = updated.lastCheck;
          const latestEditTs = updated.recentFiles?.[0]?.timestamp;
          if (!check) {
            warning = "Task marked done, but no run_checks/run_tests result has been recorded.";
          } else if (!check.success) {
            warning = "Task marked done, but the last recorded check failed.";
          } else if (latestEditTs && Date.parse(check.timestamp) < Date.parse(latestEditTs)) {
            warning = "Task marked done, but files were edited after the last recorded check.";
          }
        }
        const unverifiedEdits = formatUnverifiedReminder(
          ctx.getChatId?.() ?? ctx.getClientKey?.() ?? "default",
        );
        const { revision, lastUpdated, currentObjective, activeTask, taskStatus, todos } = updated;
        return okJson({
          revision,
          lastUpdated,
          currentObjective,
          activeTask,
          taskStatus,
          todos,
          ...(warning ? { warning } : {}),
          ...(unverifiedEdits ? { unverifiedEdits } : {}),
        });
      }),
  );

  server.registerTool(
    "add_project_decision",
    {
      annotations: getToolAnnotations("add_project_decision"),
      description: "Record project decision.",
      inputSchema: {
        title: z.string().min(1),
        reason: z.string().optional(),
        tags: z.array(z.string()).optional(),
        status: z.enum(["proposed", "accepted", "superseded"]).optional(),
        supersedes: z.string().optional(),
      },
    },
    async ({ title, reason, tags, status, supersedes }) =>
      runTool(ctx, "add_project_decision", title, async () => {
        const updated = await ctx.services.context.addDecision(
          { title, reason, tags, status, supersedes },
          ctx.getClientLabel(),
        );
        return okJson({
          ...updated,
          workspaceRoots: updated.workspaceRoots.map((r) => r.split(/[\\/]/).pop() || r),
          history: updated.history.slice(-20),
        });
      }),
  );
}
