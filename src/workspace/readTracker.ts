import { WorkspaceMCPError } from "../core/errors.js";

export type ReadCheckStatus = "ok" | "never_read" | "stale";

/**
 * Tracks files read in the current server process (LRU capped) so mutating tools
 * can enforce read-before-edit and detect stale assumptions.
 */
export class ReadTracker {
  private readonly entries = new Map<string, string>();

  constructor(private readonly maxEntries = 500) {}

  get size(): number {
    return this.entries.size;
  }

  /** `scope` (e.g. a per-chat client key) keeps one chat's reads from satisfying another's read-before-edit. */
  private keyOf(displayPath: string, scope?: string): string {
    return `${scope ?? ""}\0${displayPath.replace(/\\/g, "/")}`;
  }

  recordRead(displayPath: string, sha256: string, scope?: string): void {
    const key = this.keyOf(displayPath, scope);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, sha256);
  }

  check(displayPath: string, currentSha256: string, scope?: string): ReadCheckStatus {
    const key = this.keyOf(displayPath, scope);
    const recorded = this.entries.get(key);
    if (recorded === undefined) {
      return "never_read";
    }
    // Refresh LRU position on check
    this.entries.delete(key);
    this.entries.set(key, recorded);
    return recorded === currentSha256 ? "ok" : "stale";
  }

  clear(): void {
    this.entries.clear();
  }
}

export function buildReadRequiredError(
  displayPath: string,
  status: "never_read" | "stale",
  _currentContent: string,
  currentSha256: string,
): WorkspaceMCPError {
  const reason =
    status === "never_read"
      ? `File '${displayPath}' has not been read in this session.`
      : `File '${displayPath}' changed on disk since you last read it.`;
  return new WorkspaceMCPError(
    "READ_REQUIRED",
    `${reason} Call read_file first (sha256: ${currentSha256}).`,
  );
}
