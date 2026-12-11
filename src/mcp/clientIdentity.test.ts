import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ActiveClientRegistry,
  ClientIdentityCache,
  knownClientFromUserAgent,
  normalizeClientKey,
} from "./clientIdentity.js";

test("ClientIdentityCache remembers per token+UA and expires", () => {
  let t = 0;
  const c = new ClientIdentityCache(1000, 2, () => t);
  const a = ClientIdentityCache.keyFor("tok1", "ua-a");
  const b = ClientIdentityCache.keyFor("tok1", "ua-b");
  c.remember(a, "grok");
  c.remember(b, "gemini");
  assert.equal(c.get(a), "grok");
  assert.equal(c.get(b), "gemini");
  t = 2000;
  assert.equal(c.get(a), undefined);
});

test("ClientIdentityCache evicts oldest beyond max", () => {
  const c = new ClientIdentityCache(1e9, 2);
  c.remember("k1", "a");
  c.remember("k2", "b");
  c.remember("k3", "c");
  assert.equal(c.get("k1"), undefined);
  assert.equal(c.get("k3"), "c");
});

test("normalizeClientKey maps aliases to one key", () => {
  assert.equal(normalizeClientKey("Gemini-Web"), normalizeClientKey("gemini"));
  assert.notEqual(normalizeClientKey("gemini"), normalizeClientKey("grok"));
});

test("knownClientFromUserAgent ignores unknown agents", () => {
  assert.equal(knownClientFromUserAgent("node"), undefined);
  assert.equal(knownClientFromUserAgent("openai-mcp/1.0"), "ChatGPT");
});

test("ActiveClientRegistry lists recent clients and prunes idle ones", () => {
  let t = 0;
  const r = new ActiveClientRegistry(1000, () => t);
  r.touch({ clientKey: "grok", clientName: "Grok", lastTool: "edit_file" });
  t = 500;
  r.touch({ clientKey: "gemini", clientName: "Gemini", lastTool: "read_files" });
  assert.deepEqual(
    r.list().map((c) => c.clientKey),
    ["gemini", "grok"],
  );
  t = 1200;
  assert.deepEqual(
    r.list().map((c) => c.clientKey),
    ["gemini"],
  );
});
