import * as path from "node:path";
import { createCheckpoint, type GitCheckpoint } from "./checkpoint.js";

export const AUTO_CHECKPOINT_TOOLS = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "apply_and_verify",
  "create_file",
  "delete_file",
  "move_file",
  "copy_file",
  "insert_lines",
  "replace_range",
  "replace_symbol",
  "format_file",
  "restore_file_version",
  "lsp_rename",
]);

const DEFAULT_TIMEOUT_MS = 3000;
const seenByChat = new Map<string, Promise<GitCheckpoint | undefined>>();

export function resetAutoCheckpointsForTests(): void {
  seenByChat.clear();
}

/**
 * Creates at most one git checkpoint per (workspace root, chatId) before its first edit.
 * Skips non-git folders silently and never delays the edit past `timeoutMs`.
 */
export async function ensureAutoCheckpoint(
  root: string,
  chatId: string,
  options?: {
    timeoutMs?: number;
    createFn?: (cwd: string, label: string) => Promise<GitCheckpoint>;
  },
): Promise<GitCheckpoint | undefined> {
  const key = `${path.resolve(root)}::${chatId || "default"}`;
  const existing = seenByChat.get(key);
  if (existing) {
    return existing;
  }

  const createFn = options?.createFn ?? createCheckpoint;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const label = `auto-${(chatId || "chat").replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 20)}`;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = Promise.race([
    createFn(root, label).catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });

  seenByChat.set(key, promise);
  return promise;
}
