import type { LlmMessage } from "./types.js";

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

/** Shrinks earlier turns to at most a quarter of the context window before a new run. */
export function trimHistory(history: LlmMessage[], contextWindowTokens: number): LlmMessage[] {
  let trimmed = compactMessages(history, contextWindowTokens * 0.35);
  // ponytail: drops old turns; summarise them if users miss them
  while (estimateMessagesTokens(trimmed) > contextWindowTokens * 0.25) {
    const next = trimmed.findIndex((m, i) => i > 0 && m.role === "user");
    trimmed = next < 0 ? [] : trimmed.slice(next);
  }
  return trimmed;
}
