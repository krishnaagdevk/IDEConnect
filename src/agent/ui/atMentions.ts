import type { SecurityEngine } from "../../security/securityEngine.js";

const MAX_MENTIONS = 5;
const MAX_CHARS_PER_FILE = 20_000;

/**
 * Finds `@path` mentions in a user prompt, validates each through SecurityEngine,
 * and appends file contents (or a clear note if denied/missing) to the prompt.
 */
export async function resolveAtMentions(text: string, security: SecurityEngine): Promise<string> {
  const matches = [...text.matchAll(/(?:^|\s)@([^\s@]+)/g)];
  if (matches.length === 0) {
    return text;
  }

  const seen = new Set<string>();
  const targets: string[] = [];
  for (const m of matches) {
    const rel = m[1].replace(/[),.;:!?]+$/, "");
    if (!rel || seen.has(rel)) {
      continue;
    }
    seen.add(rel);
    targets.push(rel);
    if (targets.length >= MAX_MENTIONS) {
      break;
    }
  }

  if (targets.length === 0) {
    return text;
  }

  const attachments: string[] = [];
  for (const rel of targets) {
    try {
      const validated = await security.validateRead(rel);
      const real = await security.resolveRealRelativePath(validated.displayPath);
      if (
        real === undefined ||
        security.assertNotHardDenied(validated.displayPath, real).hardDenied ||
        security.assertNotHardDenied(validated.displayPath, real).requiresReadPrompt
      ) {
        attachments.push(`[Attached @${rel}: denied by security policy.]`);
        continue;
      }
      const file = await security.readTextOrBinaryMetadata(validated.displayPath);
      if (file.kind === "binary") {
        attachments.push(`[Attached @${rel}: binary file]\n${file.meta}`);
      } else {
        const truncated = file.content.length > MAX_CHARS_PER_FILE;
        const body = file.content.slice(0, MAX_CHARS_PER_FILE);
        attachments.push(
          `--- @${validated.displayPath}${truncated ? " (truncated to 20000 chars)" : ""} ---\n${body}`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lower = msg.toLowerCase();
      if (
        lower.includes("enoent") ||
        lower.includes("no such file") ||
        lower.includes("not found")
      ) {
        attachments.push(`[Attached @${rel}: file not found.]`);
      } else if (
        lower.includes("outside") ||
        lower.includes("traversal") ||
        lower.includes("denied")
      ) {
        attachments.push(`[Attached @${rel}: denied (${msg}).]`);
      } else {
        attachments.push(`[Attached @${rel}: unavailable (${msg}).]`);
      }
    }
  }

  return `${text}\n\n${attachments.join("\n\n")}`;
}
