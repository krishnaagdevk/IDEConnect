import type { SecurityEngine } from "../security/securityEngine.js";

export interface SystemPromptInput {
  repoMap?: string;
  gitBranch?: string;
  gitStatus?: string;
  projectInstructions?: string;
  projectContextSummary?: string;
  todosSummary?: string;
  mode?: "plan" | "act";
}

const INSTRUCTION_CANDIDATES = ["AGENTS.md", "CLAUDE.md", ".ideconnect/instructions.md"];

/** First usable instructions file, read with the same checks as any tool read. Never prompts. */
export async function loadProjectInstructions(
  security: SecurityEngine,
  maxChars = 6000,
): Promise<{ path: string; text: string; totalChars: number; truncated: boolean } | undefined> {
  for (const rel of INSTRUCTION_CANDIDATES) {
    try {
      const { displayPath } = await security.validateRead(rel);
      const real = await security.resolveRealRelativePath(displayPath);
      if (
        real === undefined ||
        security.assertNotHardDenied(displayPath, real).requiresReadPrompt
      ) {
        continue;
      }
      const file = await security.readTextOrBinaryMetadata(displayPath);
      const trimmed = file.kind === "text" ? file.content.trim() : "";
      if (trimmed) {
        return {
          path: displayPath,
          text: trimmed.slice(0, maxChars),
          totalChars: trimmed.length,
          truncated: trimmed.length > maxChars,
        };
      }
    } catch {
      // missing, denied or unreadable: try the next candidate
    }
  }
  return undefined;
}

export function buildAgentSystemPrompt(input: SystemPromptInput): string {
  const sections: string[] = [
    [
      "You are IDEConnect Agent, a careful TypeScript/software engineering assistant.",
      "Rules:",
      "- Read files before editing them.",
      "- Prefer small, surgical edits (edit_file, apply_patch).",
      "- Run checks/tests (run_checks, run_tests) after edits before claiming success.",
      "- Ask the user when requirements are ambiguous or destructive.",
    ].join("\n"),
  ];

  if (input.projectInstructions) {
    sections.push(`## Project Instructions\n${input.projectInstructions}`);
  }
  if (input.projectContextSummary) {
    sections.push(`## Project Context\n${input.projectContextSummary}`);
  }
  if (input.gitBranch || input.gitStatus) {
    sections.push(`## Git\n${[input.gitBranch, input.gitStatus].filter(Boolean).join("\n")}`);
  }
  if (input.repoMap) {
    sections.push(`## Repo Map\n${input.repoMap.slice(0, 4000)}`);
  }
  if (input.todosSummary) {
    sections.push(`## Active Todos\n${input.todosSummary}`);
  }
  if (input.mode === "plan") {
    sections.push(
      "## Plan Mode\nInvestigate the codebase using the available read-only tools, then give a short numbered plan listing the files to change and how to verify the result. Do not edit any files. Do not ask permission to start.",
    );
  }

  return sections.join("\n\n");
}
