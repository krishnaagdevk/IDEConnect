import type { PublicTunnelProvider } from "./types.js";
import { buildProviderOrder } from "./providerOrder.js";

function normalize(url: string): string | undefined {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/** True when a known previous public URL differs from the new one (chats must be updated). */
export function detectUrlChange(previous: string | undefined, next: string | undefined): boolean {
  if (!previous || !next) {
    return false;
  }
  const a = normalize(previous);
  const b = normalize(next);
  return a !== undefined && b !== undefined && a !== b;
}

/**
 * Order to try when restarting a dropped tunnel: the provider that was actually running first
 * (startup may have fallen back from the configured one), then the other.
 */
export function restartProviderOrder(
  running: PublicTunnelProvider | undefined,
  configured: PublicTunnelProvider,
  hasNgrokToken: boolean,
): PublicTunnelProvider[] {
  const base = buildProviderOrder(running ?? configured, hasNgrokToken);
  return base.length > 0 ? base : ["cloudflare"];
}
