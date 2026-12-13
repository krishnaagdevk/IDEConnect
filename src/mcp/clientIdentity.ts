import { formatMcpClientDisplayName } from "./clientLabel.js";

const IDENTITY_TTL_MS = 6 * 60 * 60 * 1000;
const IDENTITY_MAX = 500;

/**
 * Stateless MCP only sends `clientInfo` on `initialize`. This remembers the name per
 * (token, User-Agent) so later `tools/call` requests can still be attributed to the right chat.
 */
export class ClientIdentityCache {
  private readonly entries = new Map<string, { name: string; at: number }>();

  constructor(
    private readonly ttlMs = IDENTITY_TTL_MS,
    private readonly maxEntries = IDENTITY_MAX,
    private readonly now: () => number = () => Date.now(),
  ) {}

  static keyFor(tokenId: string | undefined, userAgent: string | undefined): string {
    return `${tokenId ?? "primary"}|${(userAgent ?? "").slice(0, 120)}`;
  }

  remember(key: string, name: string): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, { name, at: this.now() });
  }

  get(key: string): string | undefined {
    const hit = this.entries.get(key);
    if (!hit) {
      return undefined;
    }
    if (this.now() - hit.at > this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.name;
  }
}

/** Stable, case-insensitive key for a client display/raw name. */
export function normalizeClientKey(name: string | undefined): string {
  return formatMcpClientDisplayName(name).toLowerCase().replace(/\s+/g, "-");
}

/**
 * Last-resort client name from a User-Agent: only returned when it matches a known chat client,
 * so random library agents ("node", "undici") never become a label.
 */
export function knownClientFromUserAgent(userAgent: string | undefined): string | undefined {
  if (!userAgent) {
    return undefined;
  }
  const label = formatMcpClientDisplayName(userAgent);
  return label === userAgent.trim() || label === "An AI assistant" ? undefined : label;
}

export interface ActiveClientInfo {
  clientKey: string;
  /** clientKey plus token id: one row (and one Pause switch) per chat app and token. */
  chatId?: string;
  clientName: string;
  tokenName?: string;
  lastTool: string;
  lastSeenAt: number;
}

/** In-memory registry of chats that called a tool recently (works in stateless mode). */
export class ActiveClientRegistry {
  private readonly clients = new Map<string, ActiveClientInfo>();
  /** Kept until Resume or restart. Keys are chat ids. */
  private readonly paused = new Set<string>();

  constructor(
    private readonly idleMs = 10 * 60 * 1000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  touch(info: Omit<ActiveClientInfo, "lastSeenAt">): void {
    this.clients.set(info.chatId ?? info.clientKey, { ...info, lastSeenAt: this.now() });
    this.prune();
  }

  setPaused(chatId: string, on: boolean): void {
    if (on) {
      this.paused.add(chatId);
    } else {
      this.paused.delete(chatId);
    }
  }

  isPaused(chatId: string): boolean {
    return this.paused.has(chatId);
  }

  list(): Array<ActiveClientInfo & { chatId: string; paused: boolean }> {
    this.prune();
    return [...this.clients.entries()]
      .map(([chatId, info]) => ({ ...info, chatId, paused: this.paused.has(chatId) }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  private prune(): void {
    const cutoff = this.now() - this.idleMs;
    for (const [k, v] of this.clients) {
      // A pruned paused chat could never be resumed.
      if (v.lastSeenAt < cutoff && !this.paused.has(k)) {
        this.clients.delete(k);
      }
    }
  }
}
