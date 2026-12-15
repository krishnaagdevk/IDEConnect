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
export const PLAN_MODE_STATE_KEY = "ideconnect.agent.planMode";
const MAX_HISTORY_CHARS = 400_000;
const MAX_TURNS = 60;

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
