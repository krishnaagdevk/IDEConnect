import { DEFAULT_MODELS } from "../modelInfo.js";
import { fetchOrProviderError, iterateLines, parseRetryAfterMs } from "./http.js";
import {
  ProviderError,
  type LlmMessage,
  type LlmProvider,
  type LlmStreamChunk,
  type LlmToolSpec,
} from "../types.js";

export interface AnthropicProviderOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** Output limit per reply. Anthropic requires one; 16k leaves room for large file edits. */
  maxOutputTokens?: number;
}

const RETRYABLE_STREAM_ERRORS = new Set(["overloaded_error", "api_error", "rate_limit_error"]);

export async function* parseAnthropicSseLines(
  lines: AsyncIterable<string>,
): AsyncIterable<LlmStreamChunk> {
  let currentTool: { id: string; name: string; jsonBuf: string } | undefined;
  let sawTool = false;
  let hitMaxTokens = false;

  for await (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) {
      continue;
    }
    const payload = line.slice(5).trim();
    if (!payload) {
      continue;
    }
    const ev = JSON.parse(payload) as {
      type?: string;
      message?: {
        usage?: {
          input_tokens?: number;
          cache_creation_input_tokens?: number;
          cache_read_input_tokens?: number;
        };
      };
      error?: { type?: string; message?: string };
      content_block?: { type?: string; id?: string; name?: string };
      delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
      usage?: { output_tokens?: number };
    };

    if (ev.type === "error") {
      const kind = ev.error?.type ?? "error";
      throw new ProviderError(
        `Anthropic stream error (${kind}): ${ev.error?.message ?? "unknown"}`,
        RETRYABLE_STREAM_ERRORS.has(kind),
      );
    } else if (ev.type === "message_start") {
      // Input tokens arrive here only; message_delta repeats just the running output count.
      const u = ev.message?.usage;
      const input =
        (u?.input_tokens ?? 0) +
        (u?.cache_creation_input_tokens ?? 0) +
        (u?.cache_read_input_tokens ?? 0);
      if (input > 0) {
        yield { type: "usage", usage: { inputTokens: input, outputTokens: 0 } };
      }
    } else if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
      currentTool = {
        id: ev.content_block.id ?? "tool_1",
        name: ev.content_block.name ?? "",
        jsonBuf: "",
      };
    } else if (ev.type === "content_block_delta") {
      if (ev.delta?.type === "text_delta" && ev.delta.text) {
        yield { type: "text", delta: ev.delta.text };
      } else if (ev.delta?.type === "input_json_delta" && ev.delta.partial_json && currentTool) {
        currentTool.jsonBuf += ev.delta.partial_json;
      }
    } else if (ev.type === "content_block_stop" && currentTool) {
      sawTool = true;
      let args: Record<string, unknown> = {};
      let invalidArguments: string | undefined;
      if (currentTool.jsonBuf.trim()) {
        try {
          args = JSON.parse(currentTool.jsonBuf) as Record<string, unknown>;
        } catch (err) {
          invalidArguments = `not valid JSON (${err instanceof Error ? err.message : String(err)})`;
        }
      }
      yield {
        type: "tool_call",
        call: {
          id: currentTool.id,
          name: currentTool.name,
          arguments: args,
          ...(invalidArguments ? { invalidArguments } : {}),
        },
      };
      currentTool = undefined;
    } else if (ev.type === "message_delta") {
      if (ev.delta?.stop_reason === "max_tokens") {
        hitMaxTokens = true;
      }
      if (ev.usage?.output_tokens) {
        yield { type: "usage", usage: { inputTokens: 0, outputTokens: ev.usage.output_tokens } };
      }
    } else if (ev.type === "message_stop") {
      break;
    }
  }
  yield {
    type: "done",
    finishReason: sawTool ? "tool_calls" : hitMaxTokens ? "length" : "stop",
  };
}

export class AnthropicProvider implements LlmProvider {
  readonly id = "claude" as const;
  private readonly model: string;
  private readonly baseUrl: string;

  constructor(private readonly options: AnthropicProviderOptions) {
    this.model = options.model?.trim() || DEFAULT_MODELS.claude;
    this.baseUrl = (options.baseUrl?.trim() || "https://api.anthropic.com/v1").replace(/\/$/, "");
  }

  async *streamChat(
    messages: LlmMessage[],
    tools: LlmToolSpec[],
    options: { signal: AbortSignal; maxTokens?: number },
  ): AsyncIterable<LlmStreamChunk> {
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");

    const mapped = messages
      .filter((m) => m.role !== "system")
      .map((m) => {
        if (m.role === "assistant" && m.toolCalls?.length) {
          const blocks: Array<Record<string, unknown>> = [];
          if (m.content) blocks.push({ type: "text", text: m.content });
          for (const tc of m.toolCalls) {
            blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.arguments });
          }
          return { role: "assistant", content: blocks };
        }
        if (m.role === "tool") {
          return {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }],
          };
        }
        return { role: m.role, content: m.content };
      });

    const res = await fetchOrProviderError("Anthropic API", `${this.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.options.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: options.maxTokens ?? this.options.maxOutputTokens ?? 16_384,
        stream: true,
        ...(systemText
          ? {
              system: [{ type: "text", text: systemText, cache_control: { type: "ephemeral" } }],
            }
          : {}),
        messages: mapped,
        ...(tools.length > 0
          ? {
              tools: tools.map((t, i) => ({
                name: t.name,
                description: t.description,
                input_schema: t.inputSchema,
                ...(i === tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
              })),
            }
          : {}),
      }),
      signal: options.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ProviderError(
        `Anthropic API error (${res.status}): ${errText.slice(0, 300)}`,
        res.status === 429 || res.status >= 500,
        parseRetryAfterMs(res.headers.get("retry-after")),
        res.status,
      );
    }

    if (!res.body) {
      throw new ProviderError("Empty stream body from Anthropic API", true);
    }

    yield* parseAnthropicSseLines(iterateLines("Anthropic API", res.body, options.signal));
  }
}
