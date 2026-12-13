import * as path from "node:path";

const tails = new Map<string, Promise<unknown>>();

function normalize(abs: string): string {
  const p = path.resolve(abs);
  return process.platform === "win32" ? p.toLowerCase() : p;
}

/**
 * Serializes async work per absolute path, so "check hash then write" is atomic with respect to
 * other chats editing the same file in this process. Entries are removed when the queue drains.
 */
export async function withPathLock<T>(absPath: string, fn: () => Promise<T>): Promise<T> {
  const key = normalize(absPath);
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) {
      tails.delete(key);
    }
  }
}

/** For tests. */
export function pendingPathLockCount(): number {
  return tails.size;
}
