import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ProviderError } from "../types.js";
import { AnthropicProvider, parseAnthropicSseLines } from "./anthropic.js";

describe("AnthropicProvider SSE parser", () => {
  it("parses text_delta and tool_use blocks", async () => {
    async function* lines() {
      yield 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}';
      yield 'data: {"type":"content_block_start","content_block":{"type":"tool_use","id":"tu_1","name":"git_status"}}';
      yield 'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{}"}}';
      yield 'data: {"type":"content_block_stop"}';
      yield 'data: {"type":"message_stop"}';
    }

    const chunks = [];
    for await (const c of parseAnthropicSseLines(lines())) {
      chunks.push(c);
    }
    assert.equal(chunks[0].type, "text");
    assert.equal(chunks[1].type, "tool_call");
    if (chunks[1].type === "tool_call") {
      assert.equal(chunks[1].call.name, "git_status");
    }
    assert.equal(chunks[2].type, "done");
  });

  it("marks cut-off tool JSON with invalidArguments instead of throwing", async () => {
    async function* lines() {
      yield 'data: {"type":"content_block_start","content_block":{"type":"tool_use","id":"tu_1","name":"edit_file"}}';
      yield 'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts"}}';
      yield 'data: {"type":"content_block_stop"}';
      yield 'data: {"type":"message_stop"}';
    }
    const chunks = [];
    for await (const c of parseAnthropicSseLines(lines())) {
      chunks.push(c);
    }
    assert.equal(chunks[0].type, "tool_call");
    if (chunks[0].type === "tool_call") {
      assert.match(chunks[0].call.invalidArguments ?? "", /not valid JSON/);
    }
  });

  it("throws retryable ProviderError on overloaded stream error and non-retryable on invalid_request_error", async () => {
    async function* overloaded() {
      yield 'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
    }
    await assert.rejects(
      async () => {
        for await (const _ of parseAnthropicSseLines(overloaded())) {
          // drain
        }
      },
      (err: unknown) => err instanceof ProviderError && err.retryable === true,
    );

    async function* invalidReq() {
      yield 'data: {"type":"error","error":{"type":"invalid_request_error","message":"Bad"}}';
    }
    await assert.rejects(
      async () => {
        for await (const _ of parseAnthropicSseLines(invalidReq())) {
          // drain
        }
      },
      (err: unknown) => err instanceof ProviderError && err.retryable === false,
    );
  });

  it("reads input tokens from message_start and output tokens from message_delta without double-counting", async () => {
    async function* lines() {
      yield 'data: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":20,"cache_read_input_tokens":5}}}';
      yield 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}';
      yield 'data: {"type":"message_stop"}';
    }
    const usage = [];
    for await (const c of parseAnthropicSseLines(lines())) {
      if (c.type === "usage") {
        usage.push(c.usage);
      }
    }
    assert.deepEqual(usage, [
      { inputTokens: 125, outputTokens: 0 },
      { inputTokens: 0, outputTokens: 42 },
    ]);
  });

  it("enables ephemeral prompt caching on system prompt and last tool", async () => {
    const origFetch = globalThis.fetch;
    let sentBody: Record<string, unknown> = {};
    try {
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(c) {
            c.enqueue(enc.encode('data: {"type":"message_stop"}\n'));
            c.close();
          },
        });
        return new Response(stream, { status: 200 });
      }) as typeof fetch;

      const provider = new AnthropicProvider({ apiKey: "k" });
      for await (const _ of provider.streamChat(
        [
          { role: "system", content: "You are helpful." },
          { role: "user", content: "Hi" },
        ],
        [
          { name: "t1", description: "d1", inputSchema: {} },
          { name: "t2", description: "d2", inputSchema: {} },
        ],
        { signal: new AbortController().signal },
      )) {
        // drain
      }
      assert.deepEqual(sentBody.system, [
        { type: "text", text: "You are helpful.", cache_control: { type: "ephemeral" } },
      ]);
      const tools = sentBody.tools as Array<Record<string, unknown>>;
      assert.equal(tools[0].cache_control, undefined);
      assert.deepEqual(tools[1].cache_control, { type: "ephemeral" });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
