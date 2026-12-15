import type { LlmMessage, LlmProvider, LlmUsage } from "./types.js";

export function estimateMessagesTokens(messages: LlmMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content?.length ?? 0) + 16;
    if (m.toolCalls) {
      chars += JSON.stringify(m.toolCalls).length;
    }
  }
  return Math.ceil(chars / 4);
}

/**
 * Compacts older tool results when estimated tokens exceed 70% of `contextWindowTokens`,
 * keeping the last 4 turns verbatim and never dropping a tool call without its matching result.
 */
export function compactMessages(
  messages: LlmMessage[],
  contextWindowTokens = 128_000,
): LlmMessage[] {
  const threshold = Math.floor(contextWindowTokens * 0.7);
  if (estimateMessagesTokens(messages) <= threshold) {
    return messages;
  }

  // Keep system messages at front and last 8 messages (~4 turns) verbatim
  const splitIdx = Math.max(0, messages.length - 8);
  const older = messages.slice(0, splitIdx);
  const recent = messages.slice(splitIdx);

  const compactedOlder = older.map((m) => {
    if (m.role !== "tool" || m.content.startsWith("[compacted ")) {
      return m;
    }
    const firstLine = (m.content ?? "").split(/\r?\n/)[0]?.slice(0, 160) ?? "";
    const status = firstLine.startsWith("[") ? "error" : "ok";
    return {
      ...m,
      content: `[compacted ${m.toolName ?? "tool"} (${status}): ${firstLine}]`,
    };
  });

  return [...compactedOlder, ...recent];
}

/**
 * Makes a finished or interrupted run safe to resend to any provider: no system or orphan
 * tool messages, every call answered under a fresh unique id, assistant speaks last.
 */
export function closeHistory(messages: LlmMessage[]): LlmMessage[] {
  const closed: LlmMessage[] = [];
  let nextId = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === "system" || msg.role === "tool") {
      continue;
    }
    if (!msg.toolCalls?.length) {
      const blank = msg.role === "assistant" && !msg.content.trim();
      closed.push(blank ? { ...msg, content: "(no text)" } : msg);
      continue;
    }
    const results: LlmMessage[] = [];
    while (messages[i + 1]?.role === "tool") {
      results.push(messages[++i]);
    }
    const calls = msg.toolCalls.map((call) => ({ ...call, id: `call_h${++nextId}` }));
    closed.push({ ...msg, toolCalls: calls });
    msg.toolCalls.forEach((original, n) => {
      const at = results.findIndex((r) => r.toolCallId === original.id);
      const found = at < 0 ? undefined : results.splice(at, 1)[0];
      closed.push({
        role: "tool",
        toolCallId: calls[n].id,
        toolName: original.name,
        content:
          found?.content ??
          "Interrupted before this tool finished. It may have partly run; check the current state.",
      });
    });
  }
  if (closed.length > 0 && closed[closed.length - 1].role !== "assistant") {
    closed.push({ role: "assistant", content: "(Stopped before replying.)" });
  }
  return closed;
}

/** Splits earlier turns into dropped and kept portions so kept fits under a quarter of the window. */
export function splitTrimmedHistory(
  history: LlmMessage[],
  contextWindowTokens: number,
): { kept: LlmMessage[]; dropped: LlmMessage[] } {
  const compacted = compactMessages(history, contextWindowTokens * 0.35);
  let start = 0;
  while (
    start < compacted.length &&
    estimateMessagesTokens(compacted.slice(start)) > contextWindowTokens * 0.25
  ) {
    const next = compacted.findIndex((m, i) => i > start && m.role === "user");
    start = next < 0 ? compacted.length : next;
  }
  return {
    dropped: compacted.slice(0, start),
    kept: compacted.slice(start),
  };
}

/** Shrinks earlier turns to at most a quarter of the context window before a new run. */
export function trimHistory(history: LlmMessage[], contextWindowTokens: number): LlmMessage[] {
  return splitTrimmedHistory(history, contextWindowTokens).kept;
}

function formatTurnsForSummary(turns: LlmMessage[]): string {
  const lines: string[] = [];
  for (const m of turns) {
    if (m.role === "tool") {
      const firstLine = (m.content ?? "").split(/\r?\n/)[0]?.slice(0, 160) ?? "";
      lines.push(`[tool ${m.toolName ?? "unknown"}]: ${firstLine}`);
    } else if (m.role === "assistant") {
      const calls = m.toolCalls?.length
        ? ` [tools: ${m.toolCalls.map((c) => c.name).join(", ")}]`
        : "";
      lines.push(`assistant${calls}: ${m.content.slice(0, 800)}`);
    } else if (m.role === "user") {
      lines.push(`user: ${m.content.slice(0, 800)}`);
    }
  }
  return lines.join("\n");
}

/**
 * Summarises dropped conversation turns into a concise recap (<=250 words).
 * Returns undefined on any error or timeout so the caller can fall back to dropping.
 */
export async function summariseTurns(
  provider: LlmProvider,
  turns: LlmMessage[],
  signal: AbortSignal,
  onUsage?: (usage: LlmUsage) => void,
): Promise<string | undefined> {
  if (turns.length === 0 || signal.aborted) {
    return undefined;
  }
  const timeoutSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const prompt: LlmMessage[] = [
    {
      role: "system",
      content:
        "Summarise the conversation excerpt in at most 250 words. Include: the goal, key decisions, files changed, and what is still open.",
    },
    { role: "user", content: formatTurnsForSummary(turns) },
  ];
  try {
    let text = "";
    for await (const chunk of provider.streamChat(prompt, [], { signal: timeoutSignal })) {
      if (chunk.type === "text") {
        text += chunk.delta;
      } else if (chunk.type === "usage") {
        onUsage?.(chunk.usage);
      }
    }
    const trimmed = text.trim();
    return trimmed || undefined;
  } catch {
    return undefined;
  }
}
