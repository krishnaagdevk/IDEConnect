import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

describe("package.json security settings scope", () => {
  it("marks all security-sensitive settings as machine-scoped and disables untrustedWorkspaces", () => {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      capabilities?: { untrustedWorkspaces?: { supported?: boolean } };
      contributes?: { configuration?: { properties?: Record<string, { scope?: string }> } };
    };

    assert.equal(pkg.capabilities?.untrustedWorkspaces?.supported, false);

    const props = pkg.contributes?.configuration?.properties ?? {};
    const requiredMachineKeys = [
      "ideconnect.autonomy",
      "ideconnect.turboMode",
      "ideconnect.turbo.autoOffMinutes",
      "ideconnect.mcp.requireAuth",
      "ideconnect.mcp.port",
      "ideconnect.ngrok.enabled",
      "ideconnect.ngrok.authtoken",
      "ideconnect.ngrok.domain",
      "ideconnect.ngrok.allowEphemeralFallback",
      "ideconnect.public.provider",
      "ideconnect.cloudflared.path",
      "ideconnect.hub.enabled",
      "ideconnect.hub.port",
      "ideconnect.hub.routeRootToFocusedWindow",
      "ideconnect.clients.geminiTrust",
      "ideconnect.auditLogEnabled",
      "ideconnect.edit.requireRead",
      "ideconnect.approvalTimeoutMs",
      "ideconnect.sensitive.askPatterns",
      "ideconnect.sensitive.denyPatterns",
      "ideconnect.approvals.maxPending",
      "ideconnect.approvals.denyCooldownMs",
      "ideconnect.http.allowedPorts",
    ];

    for (const key of requiredMachineKeys) {
      assert.equal(props[key]?.scope, "machine", `Expected scope=machine for ${key}`);
    }
  });
});

describe("package.json autonomy default", () => {
  it("asks before commands and deletes by default", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
    ) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
    };
    assert.equal(
      pkg.contributes.configuration.properties["ideconnect.autonomy"]?.default,
      "workspace-auto",
    );
  });
});
