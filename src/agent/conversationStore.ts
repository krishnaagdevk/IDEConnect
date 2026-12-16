import { closeHistory } from "./compaction.js";
import type { LlmMessage, LlmUsage } from "./types.js";
import type { ChatTurnView } from "./ui/chatViewController.js";

/** What the chat panel keeps across VS Code reloads (one conversation per workspace). */
export interface ConversationSnapshot {
  version: 1;
  savedAt: number;
  turns: ChatTurnView[];
  history: LlmMessage[];
  totalUsage: LlmUsage;
  checkpointId?: string;
  planMode?: boolean;
}

export const CONVERSATION_STATE_KEY = "ideconnect.agent.conversation";
export const CONVERSATION_LIST_KEY = "ideconnect.agent.conversations";
export const ACTIVE_CONVERSATION_ID_KEY = "ideconnect.agent.activeConversationId";
export const PLAN_MODE_STATE_KEY = "ideconnect.agent.planMode";
const MAX_HISTORY_CHARS = 400_000;
const MAX_TURNS = 60;
const MAX_CONVERSATIONS = 30;

export interface StoredConversation {
  id: string;
  title: string;
  updatedAt: number;
  snapshot: ConversationSnapshot;
}

export function buildSnapshot(
  input: Omit<ConversationSnapshot, "version" | "savedAt">,
  now = Date.now(),
): ConversationSnapshot {
  let history = input.history;
  // Oldest turns go first, always at a user message so no tool call loses its result.
  while (JSON.stringify(history).length > MAX_HISTORY_CHARS) {
    const next = history.findIndex((m, i) => i > 0 && m.role === "user");
    history = next < 0 ? [] : history.slice(next);
  }
  return {
    version: 1,
    savedAt: now,
    turns: input.turns.slice(-MAX_TURNS),
    history,
    totalUsage: { ...input.totalUsage },
    checkpointId: input.checkpointId,
    planMode: input.planMode,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function validTurn(v: unknown): v is ChatTurnView {
  return (
    isObject(v) &&
    (v.role === "user" || v.role === "assistant") &&
    typeof v.text === "string" &&
    typeof v.id === "string" &&
    Array.isArray(v.toolCalls)
  );
}

function validMessage(v: unknown): v is LlmMessage {
  return (
    isObject(v) &&
    ["user", "assistant", "tool"].includes(String(v.role)) &&
    typeof v.content === "string"
  );
}

/** Returns undefined for anything that is not a snapshot this version wrote. */
export function parseSnapshot(raw: unknown): ConversationSnapshot | undefined {
  if (!isObject(raw) || raw.version !== 1) {
    return undefined;
  }
  const { turns, history, totalUsage } = raw;
  if (!Array.isArray(turns) || !Array.isArray(history) || !isObject(totalUsage)) {
    return undefined;
  }
  if (!turns.every(validTurn) || !history.every(validMessage)) {
    return undefined;
  }
  return {
    version: 1,
    savedAt: typeof raw.savedAt === "number" ? raw.savedAt : 0,
    turns: turns.map((t) => ({ ...t, toolCalls: t.toolCalls.filter(isObject) })) as ChatTurnView[],
    // A snapshot from a crash may end mid-call; this makes it safe to resend.
    history: closeHistory(history),
    totalUsage: {
      inputTokens: Number(totalUsage.inputTokens) || 0,
      outputTokens: Number(totalUsage.outputTokens) || 0,
    },
    checkpointId: typeof raw.checkpointId === "string" ? raw.checkpointId : undefined,
    planMode: typeof raw.planMode === "boolean" ? raw.planMode : undefined,
  };
}

export function deriveConversationTitle(turns: ChatTurnView[]): string {
  const firstUser = turns.find((t) => t.role === "user" && t.text.trim());
  if (!firstUser) {
    return "New chat";
  }
  const oneLine = firstUser.text.trim().replace(/\s+/g, " ");
  return oneLine.length > 48 ? `${oneLine.slice(0, 45)}...` : oneLine;
}

export function parseConversationList(raw: unknown): StoredConversation[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: StoredConversation[] = [];
  for (const item of raw) {
    if (!isObject(item) || typeof item.id !== "string" || typeof item.title !== "string") {
      continue;
    }
    const snap = parseSnapshot(item.snapshot);
    if (!snap) {
      continue;
    }
    out.push({
      id: item.id,
      title: item.title,
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : snap.savedAt,
      snapshot: snap,
    });
  }
  return out.slice(0, MAX_CONVERSATIONS);
}

export function migrateLegacyConversation(
  legacyRaw: unknown,
  listRaw: unknown,
): StoredConversation[] {
  const existing = parseConversationList(listRaw);
  if (existing.length > 0) {
    return existing;
  }
  const legacy = parseSnapshot(legacyRaw);
  if (!legacy || legacy.turns.length === 0) {
    return [];
  }
  return [
    {
      id: "legacy-1",
      title: deriveConversationTitle(legacy.turns),
      updatedAt: legacy.savedAt || Date.now(),
      snapshot: legacy,
    },
  ];
}

export function upsertConversation(
  list: StoredConversation[],
  entry: StoredConversation,
  max = MAX_CONVERSATIONS,
): StoredConversation[] {
  const filtered = list.filter((c) => c.id !== entry.id);
  return [entry, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, max);
}

export function renameConversation(
  list: StoredConversation[],
  id: string,
  title: string,
): StoredConversation[] {
  const clean = title.trim();
  if (!clean) {
    return list;
  }
  return list.map((c) => (c.id === id ? { ...c, title: clean } : c));
}

export function deleteConversation(list: StoredConversation[], id: string): StoredConversation[] {
  return list.filter((c) => c.id !== id);
}
