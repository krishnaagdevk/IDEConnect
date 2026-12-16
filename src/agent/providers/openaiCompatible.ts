import { DEFAULT_MODELS } from "../modelInfo.js";
import { fetchOrProviderError, iterateLines, parseRetryAfterMs } from "./http.js";
import {
  ProviderError,
  type LlmMessage,
  type LlmProvider,
  type LlmStreamChunk,
  type LlmToolSpec,
} from "../types.js";

export interface OpenAiCompatibleOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  headers?: Record<string, string>;
  /** Sent as the output limit when set. Left out otherwise, so the server's default applies. */
  maxOutputTokens?: number;
}

export async function* parseOpenAiSseLines(
  lines: AsyncIterable<string>,
): AsyncIterable<LlmStreamChunk> {
  const partialCalls = new Map<number, { id: string; name: string; argsJson: string }>();
  let hitLength = false;

  for await (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) {
      continue;
    }
    const payload = line.slice(5).trim();
    if (!payload) {
      continue;
    }
    if (payload === "[DONE]") {
      break;
    }

    const parsed = JSON.parse(payload) as {
      choices?: Array<{
        delta?: {
          content?: string | null;
          tool_calls?: Array<{
            index: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    if (parsed.usage) {
      yield {
        type: "usage",
        usage: {
          inputTokens: parsed.usage.prompt_tokens ?? 0,
          outputTokens: parsed.usage.completion_tokens ?? 0,
        },
      };
    }

    const choice = parsed.choices?.[0];
    if (choice?.finish_reason === "length") {
      hitLength = true;
    }
    const delta = choice?.delta;
    if (delta?.content) {
      yield { type: "text", delta: delta.content };
    }
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        const entry = partialCalls.get(tc.index) ?? {
          id: tc.id ?? `call_${tc.index}`,
          name: "",
          argsJson: "",
        };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.argsJson += tc.function.arguments;
        partialCalls.set(tc.index, entry);
      }
    }
  }

  let hadCalls = false;
  for (const entry of partialCalls.values()) {
    hadCalls = true;
    let args: Record<string, unknown> = {};
    let invalidArguments: string | undefined;
    if (entry.argsJson.trim()) {
      try {
        args = JSON.parse(entry.argsJson) as Record<string, unknown>;
      } catch (err) {
        invalidArguments = `not valid JSON (${err instanceof Error ? err.message : String(err)})`;
      }
    }
    yield {
      type: "tool_call",
      call: {
        id: entry.id,
        name: entry.name,
        arguments: args,
        ...(invalidArguments ? { invalidArguments } : {}),
      },
    };
  }

  yield { type: "done", finishReason: hadCalls ? "tool_calls" : hitLength ? "length" : "stop" };
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id = "openai-compatible" as const;
  private readonly baseUrl: string;
  private readonly model: string;

  constructor(private readonly options: OpenAiCompatibleOptions) {
    this.baseUrl = (options.baseUrl?.trim() || "https://api.openai.com/v1").replace(/\/$/, "");
    this.model = options.model?.trim() || DEFAULT_MODELS["openai-compatible"];
  }

  async *streamChat(
    messages: LlmMessage[],
    tools: LlmToolSpec[],
    options: { signal: AbortSignal; maxTokens?: number },
  ): AsyncIterable<LlmStreamChunk> {
    const mapped = messages.map((m) => {
      if (m.role === "assistant" && m.toolCalls?.length) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        };
      }
      if (m.role === "tool") {
        return {
          role: "tool",
          tool_call_id: m.toolCallId ?? "",
          content: m.content,
        };
      }
      return { role: m.role, content: m.content };
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.options.headers,
    };
    if (this.options.apiKey?.trim()) {
      headers.Authorization = `Bearer ${this.options.apiKey.trim()}`;
    }

    const limit = options.maxTokens ?? this.options.maxOutputTokens;
    // OpenAI's newer models reject max_tokens; other servers (Ollama, Moonshot) expect it.
    const outputLimit = limit
      ? this.baseUrl.includes("api.openai.com")
        ? { max_completion_tokens: limit }
        : { max_tokens: limit }
      : {};

    const res = await fetchOrProviderError(
      "OpenAI-compatible API",
      `${this.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.model,
          messages: mapped,
          stream: true,
          stream_options: { include_usage: true },
          ...outputLimit,
          ...(tools.length > 0
            ? {
                tools: tools.map((t) => ({
                  type: "function",
                  function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.inputSchema,
                  },
                })),
              }
            : {}),
        }),
        signal: options.signal,
      },
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      throw new ProviderError(
        `OpenAI-compatible error (${res.status}): ${errText.slice(0, 300)}`,
        res.status === 429 || res.status >= 500,
        retryAfterMs,
        res.status,
      );
    }

    if (!res.body) {
      throw new ProviderError("Empty stream body from OpenAI-compatible endpoint", true);
    }

    yield* parseOpenAiSseLines(iterateLines("OpenAI-compatible API", res.body, options.signal));
  }
}
