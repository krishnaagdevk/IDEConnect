import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mapMessagesToGemini,
  parseGeminiRetryDelayMs,
  parseGeminiSseLines,
  requiresThoughtSignature,
} from "./gemini.js";

describe("GeminiProvider SSE parser", () => {
  it("parses text, functionCall, usage, and retryDelay", async () => {
    assert.equal(parseGeminiRetryDelayMs('{"error":{"details":[{"retryDelay":"12.5s"}]}}'), 12500);

    async function* sampleLines() {
      yield 'data: {"candidates":[{"content":{"parts":[{"text":"Checking "}]}}]}';
      yield 'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"read_file","args":{"path":"a.ts"}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5}}';
    }

    const chunks = [];
    for await (const c of parseGeminiSseLines(sampleLines())) {
      chunks.push(c);
    }
    assert.equal(chunks[0].type, "text");
    assert.equal(chunks[1].type, "tool_call");
    if (chunks[1].type === "tool_call") {
      assert.equal(chunks[1].call.name, "read_file");
      assert.deepEqual(chunks[1].call.arguments, { path: "a.ts" });
    }
    assert.equal(chunks[2].type, "usage");
    assert.equal(chunks[3].type, "done");
  });

  it("yields one usage chunk when every stream chunk carries running totals", async () => {
    async function* lines() {
      yield 'data: {"candidates":[{"content":{"parts":[{"text":"a"}]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":1}}';
      yield 'data: {"candidates":[{"content":{"parts":[{"text":"b"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2}}';
    }
    const usage = [];
    for await (const c of parseGeminiSseLines(lines())) {
      if (c.type === "usage") {
        usage.push(c.usage);
      }
    }
    assert.deepEqual(usage, [{ inputTokens: 10, outputTokens: 2 }]);
  });

  it("preserves thoughtSignature in SSE and resends it (or fallback validator) in Gemini 3+", async () => {
    async function* lines() {
      yield 'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"read_file","args":{"path":"a.ts"}},"thoughtSignature":"sig-123"}]},"finishReason":"STOP"}]}';
    }
    const chunks = [];
    for await (const c of parseGeminiSseLines(lines())) {
      chunks.push(c);
    }
    assert.equal(chunks[0].type, "tool_call");
    if (chunks[0].type === "tool_call") {
      assert.equal(chunks[0].call.thoughtSignature, "sig-123");
    }

    assert.equal(requiresThoughtSignature("gemini-3-flash-preview"), true);
    assert.equal(requiresThoughtSignature("gemini-2.5-flash"), false);

    const mapped = mapMessagesToGemini(
      [
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "1", name: "read_file", arguments: {}, thoughtSignature: "sig-123" }],
        },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "2", name: "read_file", arguments: {} }],
        },
      ],
      { needsSignature: true },
    );
    assert.equal(mapped.contents[0].parts[0].thoughtSignature, "sig-123");
    assert.equal(mapped.contents[1].parts[0].thoughtSignature, "skip_thought_signature_validator");
  });
});
