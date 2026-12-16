import { it } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import { nodeFetch } from "./nodeFetch.js";

it("nodeFetch sends a POST, reads headers and body, and honours abort", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/hang") {
      return;
    }
    res.setHeader("x-method", req.method ?? "");
    req.pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const res = await nodeFetch(`${base}/echo`, { method: "POST", body: '{"a":1}' });
  assert.equal(res.ok, true);
  assert.equal(res.headers.get("x-method"), "POST");
  assert.deepEqual(await res.json(), { a: 1 });

  await assert.rejects(nodeFetch(`${base}/hang`, { signal: AbortSignal.timeout(100) }));
  server.closeAllConnections();
  server.close();
});
