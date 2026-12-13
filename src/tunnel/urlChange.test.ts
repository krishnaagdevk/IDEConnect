import { test } from "node:test";
import assert from "node:assert/strict";
import { detectUrlChange, restartProviderOrder } from "./urlChange.js";

test("detectUrlChange only flags a real change of a known URL", () => {
  assert.equal(detectUrlChange(undefined, "https://a.trycloudflare.com/mcp"), false);
  assert.equal(
    detectUrlChange("https://a.trycloudflare.com/mcp", "https://a.trycloudflare.com/mcp/"),
    false,
  );
  assert.equal(
    detectUrlChange("https://a.trycloudflare.com/mcp", "https://b.trycloudflare.com/mcp"),
    true,
  );
  assert.equal(detectUrlChange("not a url", "https://b.example.com/mcp"), false);
});

test("restartProviderOrder prefers the provider that was running", () => {
  // Configured ngrok, but startup fell back to cloudflare (no token): restart cloudflare first.
  assert.deepEqual(restartProviderOrder("cloudflare", "ngrok", false), ["cloudflare"]);
  assert.deepEqual(restartProviderOrder("cloudflare", "ngrok", true), ["cloudflare", "ngrok"]);
  assert.deepEqual(restartProviderOrder(undefined, "ngrok", true), ["ngrok", "cloudflare"]);
  // ngrok configured and running but token vanished: still gets a working fallback.
  assert.deepEqual(restartProviderOrder("ngrok", "ngrok", false), ["cloudflare"]);
});
