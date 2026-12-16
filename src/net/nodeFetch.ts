import * as http from "node:http";
import * as https from "node:https";

export interface NodeFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/**
 * Minimal fetch on node:http, for code running in the extension host. VS Code wraps the global
 * fetch there, and under the F5 debugger it never settles (not even on abort).
 * ponytail: buffers the whole response; not for endless streams.
 */
export function nodeFetch(url: string, init: NodeFetchInit = {}): Promise<Response> {
  const lib = url.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      { method: init.method ?? "GET", headers: init.headers, signal: init.signal },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const status = res.statusCode ?? 500;
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            headers.set(key, String(value));
          }
          const body = status === 204 || status === 304 ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers }));
        });
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}
