import { randomUUID } from "node:crypto";
import { DEFAULT_MODELS } from "../modelInfo.js";
import { adaptSchemaForGemini } from "../schemaAdapters.js";
import { fetchOrProviderError, iterateLines, parseRetryAfterMs } from "./http.js";
import {
  ProviderError,
  type LlmMessage,
  type LlmProvider,
  type LlmStreamChunk,
  type LlmToolSpec,
} from "../types.js";

export interface GeminiProviderOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** Sent as maxOutputTokens when set. */
  maxOutputTokens?: number;
}

/** Gemini 3 and later reject a function call in history that has no thought signature. */
export function requiresThoughtSignature(model: string): boolean {
  const major = /^gemini-(\d+)/i.exec(model)?.[1];
  return major !== undefined && Number(major) >= 3;
}

/** Documented escape hatch for calls the model did not produce (another provider, old chats). */
const SKIP_SIGNATURE_VALIDATION = "skip_thought_signature_validator";

export function parseGeminiRetryDelayMs(errorBody: string): number | undefined {
  const m = errorBody.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
  if (m) {
    return Math.ceil(Number(m[1]) * 1000);
  }
  return undefined;
}

export function mapMessagesToGemini(
  messages: LlmMessage[],
  options: { needsSignature?: boolean } = {},
): {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }>;
} {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content) {
        systemParts.push({ text: msg.content });
      }
      continue;
    }
    if (msg.role === "user") {
      contents.push({ role: "user", parts: [{ text: msg.content }] });
      continue;
    }
    if (msg.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      msg.toolCalls?.forEach((tc, i) => {
        // Only the first call of a parallel batch carries a signature.
        const signature =
          tc.thoughtSignature ??
          (options.needsSignature && i === 0 ? SKIP_SIGNATURE_VALIDATION : undefined);
        parts.push({
          functionCall: { name: tc.name, args: tc.arguments },
          ...(signature ? { thoughtSignature: signature } : {}),
        });
      });
      if (parts.length > 0) {
        contents.push({ role: "model", parts });
      }
      continue;
    }
    if (msg.role === "tool") {
      const part = {
        functionResponse: {
          name: msg.toolName ?? "tool",
          response: { result: msg.content },
        },
      };
      // All answers to one batch of calls must share a single turn.
      const last = contents.at(-1);
      if (last?.role === "user" && last.parts.every((p) => "functionResponse" in p)) {
        last.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
    }
  }

  return {
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    contents,
  };
}

export async function* parseGeminiSseLines(
  lines: AsyncIterable<string>,
): AsyncIterable<LlmStreamChunk> {
  let sawToolCall = false;
  // Gemini repeats running totals on every chunk, so only the last one is reported.
  let usage: Extract<LlmStreamChunk, { type: "usage" }> | undefined;
  for await (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) {
      continue;
    }
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") {
      continue;
    }
    const parsed = JSON.parse(payload) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name: string; args?: Record<string, unknown> };
            thoughtSignature?: string;
          }>;
        };
        finishReason?: string;
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };

    const candidate = parsed.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    for (const part of parts) {
      if (part.text) {
        yield { type: "text", delta: part.text };
      }
      if (part.functionCall) {
        sawToolCall = true;
        yield {
          type: "tool_call",
          call: {
            id: randomUUID(),
            name: part.functionCall.name,
            arguments: part.functionCall.args ?? {},
            ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
          },
        };
      }
    }
    if (parsed.usageMetadata) {
      usage = {
        type: "usage",
        usage: {
          inputTokens: parsed.usageMetadata.promptTokenCount ?? 0,
          outputTokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
        },
      };
    }
    if (candidate?.finishReason === "STOP" || candidate?.finishReason === "MAX_TOKENS") {
      if (usage) {
        yield usage;
      }
      yield {
        type: "done",
        finishReason: sawToolCall
          ? "tool_calls"
          : candidate.finishReason === "MAX_TOKENS"
            ? "length"
            : "stop",
      };
      return;
    }
  }
  if (usage) {
    yield usage;
  }
  yield { type: "done", finishReason: sawToolCall ? "tool_calls" : "stop" };
}

export class GeminiProvider implements LlmProvider {
  readonly id = "gemini" as const;
  private readonly model: string;
  private readonly baseUrl: string;

  constructor(private readonly options: GeminiProviderOptions) {
    this.model = options.model?.trim() || DEFAULT_MODELS.gemini;
    this.baseUrl = options.baseUrl?.trim() || "https://generativelanguage.googleapis.com/v1beta";
  }

  async *streamChat(
    messages: LlmMessage[],
    tools: LlmToolSpec[],
    options: { signal: AbortSignal; maxTokens?: number },
  ): AsyncIterable<LlmStreamChunk> {
    const mapped = mapMessagesToGemini(messages, {
      needsSignature: requiresThoughtSignature(this.model),
    });
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(this.options.apiKey)}`;

    const limit = options.maxTokens ?? this.options.maxOutputTokens;
    const body: Record<string, unknown> = {
      ...mapped,
      ...(tools.length > 0
        ? {
            tools: [
              {
                functionDeclarations: tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parameters: adaptSchemaForGemini(t.inputSchema),
                })),
              },
            ],
          }
        : {}),
      ...(limit ? { generationConfig: { maxOutputTokens: limit } } : {}),
    };

    const res = await fetchOrProviderError("Gemini API", url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const retryable = res.status === 429 || res.status === 503 || res.status >= 500;
      const retryAfterMs =
        parseGeminiRetryDelayMs(errText) ?? parseRetryAfterMs(res.headers.get("retry-after"));
      throw new ProviderError(
        `Gemini API error (${res.status}): ${errText.slice(0, 300)}`,
        retryable,
        retryAfterMs,
        res.status,
      );
    }

    if (!res.body) {
      throw new ProviderError("Gemini API returned empty stream body", true);
    }

    yield* parseGeminiSseLines(iterateLines("Gemini API", res.body, options.signal));
  }
}
