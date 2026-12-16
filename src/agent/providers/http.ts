import { ProviderError } from "../types.js";

function isAbort(err: unknown, signal?: AbortSignal | null): boolean {
  return Boolean(signal?.aborted) || (err instanceof Error && err.name === "AbortError");
}

/** fetch, but a network failure becomes a retryable ProviderError. A user abort stays an abort. */
export async function fetchOrProviderError(
  name: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (isAbort(err, init.signal)) {
      throw err;
    }
    const cause = err instanceof Error ? (err.cause as Error | undefined) : undefined;
    const detail = cause?.message ?? (err instanceof Error ? err.message : String(err));
    throw new ProviderError(`${name}: could not reach the server (${detail})`, true);
  }
}

/** Splits a streamed response into lines. A connection dropped mid-stream is retryable. */
export async function* iterateLines(
  name: string,
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      let chunk: { done: boolean; value?: Uint8Array };
      try {
        chunk = await reader.read();
      } catch (err) {
        if (isAbort(err, signal)) {
          throw err;
        }
        throw new ProviderError(`${name}: the connection dropped mid-reply`, true);
      }
      if (chunk.done) {
        break;
      }
      buf += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? "";
      for (const p of parts) {
        yield p;
      }
    }
    if (buf) {
      yield buf;
    }
  } finally {
    reader.releaseLock();
  }
}

export function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const secs = Number(value);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : undefined;
}
