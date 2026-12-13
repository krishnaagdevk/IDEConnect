const WINDOW_MS = 60_000;
const MAX_FAILURES = 30;
const MAX_KEYS = 10_000;

function isLoopback(remote: string): boolean {
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

/**
 * Rate-limit key for a request. `X-Forwarded-For` is only believed when the connection comes from
 * loopback (our own tunnel process) AND a public tunnel is active, and then only the LAST hop:
 * proxies append the real client address, while anything before it is client-controlled.
 */
export function rateLimitKey(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  tunnelActive: boolean,
): string {
  const remote = remoteAddress ?? "unknown";
  if (tunnelActive && isLoopback(remote)) {
    const raw = Array.isArray(forwardedFor) ? forwardedFor.join(",") : forwardedFor;
    const hops = raw
      ?.split(",")
      .map((h) => h.trim())
      .filter(Boolean);
    const last = hops?.[hops.length - 1];
    if (last) {
      return last.slice(0, 64);
    }
  }
  return remote;
}

/** Sliding-window failed-auth counter that prunes itself and is bounded in size. */
export class FailedAuthLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly maxFailures = MAX_FAILURES,
    private readonly windowMs = WINDOW_MS,
    private readonly maxKeys = MAX_KEYS,
  ) {}

  get size(): number {
    return this.failures.size;
  }

  isLimited(key: string): boolean {
    const recent = this.recent(key);
    if (recent.length === 0) {
      this.failures.delete(key);
      return false;
    }
    return recent.length >= this.maxFailures;
  }

  record(key: string): void {
    const recent = this.recent(key);
    recent.push(this.now());
    // Re-insert so Map order tracks recency, then enforce the key cap (drop oldest first).
    this.failures.delete(key);
    this.failures.set(key, recent);
    this.prune();
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    return (this.failures.get(key) ?? []).filter((t) => t > cutoff);
  }

  private prune(): void {
    const cutoff = this.now() - this.windowMs;
    for (const [k, v] of this.failures) {
      if (v[v.length - 1] <= cutoff) {
        this.failures.delete(k);
      }
    }
    while (this.failures.size > this.maxKeys) {
      const oldest = this.failures.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.failures.delete(oldest);
    }
  }
}
