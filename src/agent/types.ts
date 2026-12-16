export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Set by a provider when the model's arguments were cut off or not valid JSON. */
  invalidArguments?: string;
  /** Gemini only: an opaque value the API requires back on this call in later requests. */
  thoughtSignature?: string;
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: LlmToolCall[];
}

export interface LlmToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export type LlmStreamChunk =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: LlmToolCall }
  | { type: "usage"; usage: LlmUsage }
  | { type: "done"; finishReason: "stop" | "tool_calls" | "length" | "error" };

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterMs?: number,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface LlmProvider {
  readonly id: "gemini" | "claude" | "openai-compatible" | "fake";
  streamChat(
    messages: LlmMessage[],
    tools: LlmToolSpec[],
    options: { signal: AbortSignal; maxTokens?: number },
  ): AsyncIterable<LlmStreamChunk>;
}
