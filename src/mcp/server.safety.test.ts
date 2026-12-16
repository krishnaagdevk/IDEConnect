import * as assert from "node:assert/strict";
import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { McpTestHarness } from "../testing/mcpHarness.js";

describe("MCP server safety smoke tests", () => {
  let harness: McpTestHarness | undefined;

  afterEach(async () => {
    if (harness) {
      await harness.dispose();
      harness = undefined;
    }
  });

  it("lists tools over HTTP with a valid token", async () => {
    harness = await McpTestHarness.create({ toolProfile: "core" });
    const tools = await harness.listTools();
    assert.ok(tools.length > 0);
    assert.ok(tools.some((t) => t.name === "read_file"));
  });

  it("reads a normal file without prompting", async () => {
    harness = await McpTestHarness.create();
    fs.writeFileSync(path.join(harness.workspaceDir, "hello.txt"), "world\n", "utf8");

    const res = await harness.callTool("read_file", { path: "hello.txt" });
    assert.equal(res.isError ?? false, false);
    const text = res.content?.map((c) => c.text ?? "").join("\n") ?? "";
    assert.match(text, /world/);
    assert.equal(harness.prompts().length, 0);
  });

  it("prompts when reading .env and returns an error with no content when denied", async () => {
    harness = await McpTestHarness.create();
    fs.writeFileSync(
      path.join(harness.workspaceDir, ".env"),
      "SECRET_KEY=top_secret_canary\n",
      "utf8",
    );
    harness.scriptPrompts("Deny");

    const res = await harness.callTool("read_file", { path: ".env" });
    assert.equal(res.isError, true);
    const text = res.content?.map((c) => c.text ?? "").join("\n") ?? "";
    assert.doesNotMatch(text, /top_secret_canary/);
    assert.equal(harness.prompts().length, 1);
  });

  it("leaves the file on disk unchanged when a write prompt is denied", async () => {
    harness = await McpTestHarness.create();
    const target = path.join(harness.workspaceDir, "note.txt");
    fs.writeFileSync(target, "original\n", "utf8");
    harness.scriptPrompts("Deny");

    const res = await harness.callTool("write_file", {
      path: "note.txt",
      content: "overwritten\n",
    });
    assert.equal(res.isError, true);
    assert.equal(fs.readFileSync(target, "utf8"), "original\n");
  });

  it("prompts on redirection command echo x > a.js in ask mode and writes nothing when denied", async () => {
    harness = await McpTestHarness.create();
    harness.scriptPrompts("Deny");

    const res = await harness.callTool("run_command", { command: "echo pwned > a.js" });
    assert.equal(res.isError, true);
    assert.equal(harness.prompts().length, 1);
    assert.equal(fs.existsSync(path.join(harness.workspaceDir, "a.js")), false);
  });

  it("prompts for run_checks scripts, trusts until package.json changes, and prompts again on change", async () => {
    harness = await McpTestHarness.create({ config: { "approvals.denyCooldownMs": 0 } });
    const pkgPath = path.join(harness.workspaceDir, "package.json");
    const markerPath = path.join(harness.workspaceDir, "ran.txt");
    fs.writeFileSync(
      pkgPath,
      JSON.stringify({
        name: "tmp",
        scripts: {
          test: "node -e \"require('fs').writeFileSync('ran.txt','v1')\"",
        },
      }),
      "utf8",
    );

    // Deny first
    harness.scriptPrompts("Deny");
    const denied = await harness.callTool("run_checks", { which: ["test"] });
    assert.equal(denied.isError, true);
    assert.equal(fs.existsSync(markerPath), false);

    // Trust until changed
    harness.clearPrompts();
    harness.scriptPrompts("Trust until changed");
    const first = await harness.callTool("run_checks", { which: ["test"] });
    assert.equal(first.isError ?? false, false);
    assert.equal(fs.readFileSync(markerPath, "utf8"), "v1");
    assert.equal(harness.prompts().length, 1);

    // Second run: no prompt
    harness.clearPrompts();
    const second = await harness.callTool("run_checks", { which: ["test"] });
    assert.equal(second.isError ?? false, false);
    assert.equal(harness.prompts().length, 0);

    // Change package.json script -> prompts again
    fs.writeFileSync(
      pkgPath,
      JSON.stringify({
        name: "tmp",
        scripts: {
          test: "node -e \"require('fs').writeFileSync('ran.txt','v2')\"",
        },
      }),
      "utf8",
    );
    harness.clearPrompts();
    harness.scriptPrompts("Deny");
    const afterChange = await harness.callTool("run_checks", { which: ["test"] });
    assert.equal(afterChange.isError, true);
    assert.equal(harness.prompts().length, 1);
    assert.equal(fs.readFileSync(markerPath, "utf8"), "v1");
  });

  it("never leaks canary from never-read .env on edit_file", async () => {
    harness = await McpTestHarness.create();
    fs.writeFileSync(path.join(harness.workspaceDir, ".env"), "CANARY=super_secret_123\n", "utf8");

    const res = await harness.callTool("edit_file", {
      path: ".env",
      old_string: "CANARY=super_secret_123",
      new_string: "CANARY=changed",
    });
    assert.equal(res.isError, true);
    const text = res.content?.map((c) => c.text ?? "").join("\n") ?? "";
    assert.doesNotMatch(text, /super_secret_123/);
    assert.match(text, /READ_REQUIRED/);
  });

  it("blocks hard-denied files even in full autonomy mode", async () => {
    harness = await McpTestHarness.create({
      config: {
        autonomy: "full",
        "sensitive.denyPatterns": ["**/customer-data/**"],
      },
    });
    fs.mkdirSync(path.join(harness.workspaceDir, "customer-data"), { recursive: true });
    fs.writeFileSync(
      path.join(harness.workspaceDir, "customer-data", "users.json"),
      '{"secret":"canary_customer"}\n',
      "utf8",
    );

    const readRes = await harness.callTool("read_file", { path: "customer-data/users.json" });
    assert.equal(readRes.isError, true);
    const text = readRes.content?.map((c) => c.text ?? "").join("\n") ?? "";
    assert.match(text, /SENSITIVE_ACCESS_DENIED/);
    assert.doesNotMatch(text, /canary_customer/);
  });

  it("prompts separately for two concurrent edit_file calls with different content", async () => {
    harness = await McpTestHarness.create();
    const target = path.join(harness.workspaceDir, "concurrent.txt");
    fs.writeFileSync(target, "hello world\n", "utf8");

    // Read first so readTracker is satisfied
    await harness.callTool("read_file", { path: "concurrent.txt" });
    harness.clearPrompts();

    // First edit allowed, second edit denied
    harness.scriptPrompts("Allow", "Deny");
    const [r1, r2] = await Promise.all([
      harness.callTool("edit_file", {
        path: "concurrent.txt",
        old_string: "hello",
        new_string: "hi",
      }),
      harness.callTool("edit_file", {
        path: "concurrent.txt",
        old_string: "world",
        new_string: "there",
      }),
    ]);

    assert.equal(harness.prompts().length, 2);
    assert.notEqual(Boolean(r1.isError), Boolean(r2.isError));
  });

  it("accepts browser requests from the public tunnel host only after it is registered", async () => {
    harness = await McpTestHarness.create({ toolProfile: "core" });
    const status = (): Promise<number> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: harness!.port,
            path: "/healthz",
            headers: { Origin: "https://demo.ngrok-free.app" },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
    assert.equal(await status(), 403);
    harness.setTunnelHost("demo.ngrok-free.app");
    assert.equal(await status(), 200);
  });

  it("serves 18 tools under 17,000 bytes on /mcp/lite with checkpoints and lsp_document_symbols", async () => {
    harness = await McpTestHarness.create({ toolProfile: "core" });
    const res = await fetch(`http://127.0.0.1:${harness.port}/mcp/lite`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${harness.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
    });
    assert.equal(res.status, 200);
    const raw = await res.text();
    const payload = JSON.parse(raw) as { result: { tools: Array<{ name: string }> } };
    const names = payload.result.tools.map((t) => t.name);
    assert.equal(names.length, 18);
    assert.ok(names.includes("get_repo_map"));
    assert.ok(names.includes("lsp_document_symbols"));
    assert.ok(names.includes("apply_and_verify"));
    assert.ok(names.includes("create_checkpoint"));
    assert.ok(names.includes("restore_checkpoint"));
    assert.ok(
      Buffer.byteLength(raw, "utf8") < 17_000,
      `lite tools/list was ${Buffer.byteLength(raw, "utf8")} bytes`,
    );
  });

  it("serves core tools/list under 24,000 bytes", async () => {
    harness = await McpTestHarness.create({ toolProfile: "core" });
    const res = await fetch(`http://127.0.0.1:${harness.port}/mcp/core`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${harness.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 100, method: "tools/list", params: {} }),
    });
    assert.equal(res.status, 200);
    const raw = await res.text();
    const bytes = Buffer.byteLength(raw, "utf8");
    assert.ok(bytes < 24_000, `core tools/list was ${bytes} bytes`);
  });

  it("replays identical insert_lines once and re-applies after undo_edit", async () => {
    harness = await McpTestHarness.create({
      toolProfile: "full",
      config: { autonomy: "workspace-auto" },
    });
    const target = path.join(harness.workspaceDir, "idem.txt");
    fs.writeFileSync(target, "line1\nline2\n", "utf8");

    await harness.callTool("read_file", { path: "idem.txt" });

    const r1 = await harness.callTool("insert_lines", {
      path: "idem.txt",
      after_line: 1,
      text: "inserted",
    });
    assert.equal(r1.isError ?? false, false);
    assert.equal(fs.readFileSync(target, "utf8"), "line1\ninserted\nline2\n");

    const r2 = await harness.callTool("insert_lines", {
      path: "idem.txt",
      after_line: 1,
      text: "inserted",
    });
    assert.equal(r2.isError ?? false, false);
    assert.match(r2.content?.map((c) => c.text ?? "").join("\n") ?? "", /replayed: true/);
    assert.equal(fs.readFileSync(target, "utf8"), "line1\ninserted\nline2\n");

    // Simulate user undo on disk and re-read
    fs.writeFileSync(target, "line1\nline2\n", "utf8");
    await harness.callTool("read_file", { path: "idem.txt" });

    const r3 = await harness.callTool("insert_lines", {
      path: "idem.txt",
      after_line: 1,
      text: "inserted",
    });
    assert.equal(r3.isError ?? false, false);
    assert.equal(fs.readFileSync(target, "utf8"), "line1\ninserted\nline2\n");
  });
});

describe("Phase 2 safety & workflow checks", () => {
  it("LB-P2-T06: start_session is first in tools/list and returns full bootstrap under 5000 chars", async (t) => {
    const harness = await McpTestHarness.create({ toolProfile: "core" });
    t.after(() => harness.dispose());

    const tools = await harness.listTools();
    assert.equal(tools[0]?.name, "start_session");

    const res = await harness.callTool("start_session", {});
    assert.equal(res.isError ?? false, false);
    const raw = res.content?.[res.content.length - 1]?.text ?? "";
    assert.ok(raw.length < 5000, `start_session too large: ${raw.length}`);
    const parsed = JSON.parse(raw);
    assert.ok(typeof parsed.session === "string" && parsed.session.length > 0);
    assert.ok("project" in parsed);
    assert.ok("git" in parsed);
    assert.ok("context" in parsed);
    assert.ok("checks" in parsed);
    assert.ok("latestCheckpoint" in parsed);
    assert.ok("rules" in parsed);
    assert.ok("next_step" in parsed);
  });

  it("LB-P2-T03: apply_patch dry_run prompts nothing; 5-file patch shows 1 dialog", async (t) => {
    const harness = await McpTestHarness.create({ toolProfile: "core" });
    t.after(() => harness.dispose());

    const patch = [
      "*** Begin Patch",
      "*** Add File: p1.txt",
      "+one",
      "*** Add File: p2.txt",
      "+two",
      "*** Add File: p3.txt",
      "+three",
      "*** Add File: p4.txt",
      "+four",
      "*** Add File: p5.txt",
      "+five",
      "*** End Patch",
    ].join("\n");

    const dry = await harness.callTool("apply_patch", { patch_text: patch, dry_run: true });
    assert.equal(dry.isError ?? false, false);
    assert.equal(harness.prompts().length, 0);
    assert.equal(fs.existsSync(path.join(harness.workspaceDir, "p1.txt")), false);

    harness.scriptPrompts("Apply all");
    const applied = await harness.callTool("apply_patch", { patch_text: patch });
    assert.equal(applied.isError ?? false, false);
    assert.equal(harness.prompts().length, 1);
    assert.equal(fs.readFileSync(path.join(harness.workspaceDir, "p5.txt"), "utf8").trim(), "five");
  });

  it("LB-P2-T01 & T08: structured error envelope + audit record with command and sessionId", async (t) => {
    const harness = await McpTestHarness.create({ toolProfile: "core" });
    t.after(() => harness.dispose());

    harness.scriptPrompts("Deny");
    const denied = await harness.callTool("create_file", { path: "blocked.txt", content: "x" });
    assert.equal(denied.isError, true);
    assert.ok((denied.content?.length ?? 0) >= 2);
    const env = JSON.parse(denied.content?.[denied.content.length - 1]?.text ?? "{}");
    assert.equal(env.error.code, "USER_PERMISSION_DENIED");
    assert.ok(env.error.next_step.includes("The user declined"));
    assert.ok(!/turbo/i.test(JSON.stringify(denied)));

    harness.scriptPrompts("Allow");
    const cmdRes = await harness.callTool("run_command", { command: "echo hello-audit" });
    assert.equal(cmdRes.isError ?? false, false);
    await new Promise((r) => setTimeout(r, 50));
    const records = await harness.services.audit.readRecent(20);
    const cmdRec = records.find((r) => r.operation === "run_command");
    assert.ok(cmdRec);
    assert.equal(cmdRec.command, "echo hello-audit");
    assert.ok(typeof cmdRec.sessionId === "string" && cmdRec.sessionId.length > 0);
  });

  it("LB-P4-T01: handoff written by one client is returned first by a second client's start_session", async (t) => {
    const harness = await McpTestHarness.create({ toolProfile: "core" });
    t.after(() => harness.dispose());

    const tokA = await harness.services.auth.createNamedToken("Claude-A", { scope: "full" });
    const tokB = await harness.services.auth.createNamedToken("Gemini-B", { scope: "full" });

    const upd = await harness.callTool(
      "update_project_context",
      {
        handoff: {
          done: ["Fixed auth"],
          next_step: "Run integration tests in Phase 4",
          open_questions: [],
          verified: true,
        },
      },
      tokA.token,
    );
    assert.equal(upd.isError ?? false, false);

    const boot = await harness.callTool("start_session", {}, tokB.token);
    assert.equal(boot.isError ?? false, false);
    const parsed = JSON.parse(boot.content?.[boot.content.length - 1]?.text ?? "{}");
    assert.equal(parsed.handoff?.next_step, "Run integration tests in Phase 4");
    assert.equal(parsed.handoff?.automatic, false);
  });
});

describe("Token scope and identity through the Hub", () => {
  const HUB_SECRET = "hub-secret-for-tests";
  let harness: McpTestHarness | undefined;

  afterEach(async () => {
    await harness?.dispose();
    harness = undefined;
  });

  async function post(
    token: string,
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
    query = "",
  ) {
    const res = await fetch(harness!.url + query, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": "same-agent/1.0",
        ...(query ? {} : { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const raw = await res.text();
    const data = raw.startsWith("{") ? raw : (raw.match(/^data: (\{.*)$/m)?.[1] ?? "{}");
    return { sessionId: res.headers.get("mcp-session-id"), payload: JSON.parse(data) };
  }

  const viaHub = {
    "x-ideconnect-hub-secret": HUB_SECRET,
    "x-ideconnect-project-slug": "test-workspace",
  };
  const edit = {
    name: "edit_file",
    arguments: { path: "a.txt", old_string: "before", new_string: "after" },
  };
  const read = { name: "read_file", arguments: { path: "a.txt" } };
  const init = (name: string) => ({
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name, version: "1" },
  });

  async function create(sessionMode: "stateless" | "stateful" = "stateless") {
    harness = await McpTestHarness.create({
      hubSecret: HUB_SECRET,
      sessionMode,
      config: { autonomy: "unrestricted" },
    });
    const file = path.join(harness.workspaceDir, "a.txt");
    fs.writeFileSync(file, "before\n", "utf8");
    return { auth: harness.services.auth, content: () => fs.readFileSync(file, "utf8") };
  }

  async function assertReadOnly(token: string, headers: Record<string, string>, query = "") {
    const listed = await post(token, "tools/list", {}, headers, query);
    const names = listed.payload.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes("read_file"));
    assert.ok(!names.includes("edit_file"));
    const readRes = await post(token, "tools/call", read, headers, query);
    assert.match(JSON.stringify(readRes.payload), /before/);
    await post(token, "tools/call", edit, headers, query);
  }

  it("keeps a read token read-only through the Hub, header or query", async () => {
    const { auth, content } = await create();
    const ro = await auth.createNamedToken("RO", { scope: "read" });
    await assertReadOnly(ro.token, viaHub);
    await assertReadOnly(ro.token, viaHub, `?access_token=${ro.token}`);
    assert.equal(content(), "before\n");
  });

  it("lets full, primary and project tokens edit through the Hub", async () => {
    const { auth, content } = await create();
    const full = await auth.createNamedToken("Full", { scope: "full" });
    const project = await auth.ensureProjectToken("test-workspace");
    const cases: Array<[string, Record<string, string>]> = [
      [full.token, viaHub],
      // The Hub matches "bearer" case-insensitively, so the window must too.
      [full.token, { ...viaHub, Authorization: `bearer ${full.token}` }],
      [harness!.token, viaHub],
      [project, viaHub],
    ];
    for (const [token, headers] of cases) {
      fs.writeFileSync(path.join(harness!.workspaceDir, "a.txt"), "before\n", "utf8");
      await post(token, "tools/call", read, headers);
      await post(token, "tools/call", edit, headers);
      assert.equal(content(), "after\n");
    }
  });

  it("gives an unresolvable token read scope only", async () => {
    const { content } = await create();
    await assertReadOnly("local_from_another_editor", viaHub);
    assert.equal(content(), "before\n");
  });

  it("applies the token profile through the Hub", async () => {
    const { auth } = await create();
    const tok = await auth.createNamedToken("Lite", { scope: "full" });
    await auth.updateNamedToken(tok.id, { profile: "lite" });
    const hub = await post(tok.token, "tools/list", {}, viaHub);
    assert.equal(hub.payload.result.tools.length, 18);
  });

  // Covers the identity cache (token id + User-Agent) and the token-name fallback. Two tokens
  // whose chats report the same clientInfo name still share a client key.
  it("keeps two named tokens with one User-Agent apart through the Hub", async () => {
    const { auth } = await create();
    const a = await auth.createNamedToken("Alpha");
    const b = await auth.createNamedToken("Beta");
    const keys = () => harness!.services.activeClients.list().map((c) => c.clientKey);

    await post(a.token, "tools/call", read, viaHub);
    await post(b.token, "tools/call", read, viaHub);
    assert.equal(new Set(keys()).size, 2);

    await post(a.token, "initialize", init("first-chat"), viaHub);
    await post(b.token, "initialize", init("second-chat"), viaHub);
    await post(a.token, "tools/call", read, viaHub);
    assert.ok(keys().some((k) => k.includes("first")));
  });

  for (const [label, hubHeaders] of [
    ["directly", {}],
    ["through the Hub", viaHub],
  ] as const) {
    it(`keeps a read token read-only in stateful mode ${label}`, async () => {
      const { auth, content } = await create("stateful");
      const ro = await auth.createNamedToken("RO", { scope: "read" });
      const { sessionId } = await post(ro.token, "initialize", init("chat"), hubHeaders);
      assert.ok(sessionId);
      await assertReadOnly(ro.token, { ...hubHeaders, "mcp-session-id": sessionId });
      assert.equal(content(), "before\n");
    });
  }
});

describe("start_session project rules", () => {
  let harness: McpTestHarness;
  afterEach(() => harness.dispose());

  const boot = async () => {
    const res = await harness.callTool("start_session", {});
    assert.equal(res.isError ?? false, false);
    const raw = res.content?.[res.content.length - 1]?.text ?? "";
    return { raw, payload: JSON.parse(raw) };
  };
  const put = (name: string, content: string) =>
    fs.writeFileSync(path.join(harness.workspaceDir, name), content, "utf8");

  it("includes AGENTS.md with path and note, and omits the key without a file", async () => {
    harness = await McpTestHarness.create();
    assert.equal("project_rules" in (await boot()).payload, false);

    put("AGENTS.md", "\n  Use tabs.  \n");
    const { payload } = await boot();
    assert.equal(payload.project_rules.path, "AGENTS.md");
    assert.equal(payload.project_rules.text, "Use tabs.");
    assert.match(payload.project_rules.note, /cannot grant permission/);
    assert.doesNotMatch(payload.project_rules.note, /First part only/);
  });

  it("stays under 5000 chars with a huge rules file and many todos", async () => {
    harness = await McpTestHarness.create();
    put("AGENTS.md", '"a"\n'.repeat(5000));
    await harness.services.context.updateContext({
      todos: Array.from({ length: 30 }, (_, i) => `todo ${i} ${"x".repeat(400)}`),
    });
    const { raw, payload } = await boot();
    assert.ok(raw.length < 5000, `start_session too large: ${raw.length}`);
    assert.ok(payload.project_rules.text.length < 1500);
    assert.match(
      payload.project_rules.note,
      /First part only \(\d+ chars in total\): read AGENTS\.md/,
    );
    assert.equal(payload.project_rules.note.match(/First part only/g).length, 1);
  });

  it("skips a hard-denied AGENTS.md for CLAUDE.md, without prompting", async () => {
    harness = await McpTestHarness.create({
      config: { "sensitive.denyPatterns": ["AGENTS.md"] },
    });
    put("AGENTS.md", "denied_canary");
    put("CLAUDE.md", "fallback rules");
    const { raw, payload } = await boot();
    assert.equal(payload.project_rules.path, "CLAUDE.md");
    assert.doesNotMatch(raw, /denied_canary/);
    assert.equal(harness.prompts().length, 0);
  });

  it("does not return an AGENTS.md symlinked outside the root", async (t) => {
    harness = await McpTestHarness.create();
    const outside = path.join(harness.rootDir, "outside.md");
    fs.writeFileSync(outside, "outside_canary", "utf8");
    try {
      fs.symlinkSync(outside, path.join(harness.workspaceDir, "AGENTS.md"), "file");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EPERM") {
        t.skip("symlinks need extra rights on this machine");
        return;
      }
      throw err;
    }
    const { raw, payload } = await boot();
    assert.equal("project_rules" in payload, false);
    assert.doesNotMatch(raw, /outside_canary/);
  });

  it("returns the rules from the start_session prompt too", async () => {
    harness = await McpTestHarness.create();
    put("AGENTS.md", "prompt_rules_marker");
    const res = await harness.rpc("prompts/get", { name: "start_session" });
    assert.match(JSON.stringify(res), /prompt_rules_marker/);
  });
});

describe("workspace-auto default and master token in URLs", () => {
  let harness: McpTestHarness | undefined;
  afterEach(async () => {
    await harness?.dispose();
    harness = undefined;
  });

  it("applies edits silently but asks before commands and deletes", async () => {
    harness = await McpTestHarness.create({
      toolProfile: "full",
      config: { autonomy: "workspace-auto", "approvals.denyCooldownMs": 0 },
    });
    const file = path.join(harness.workspaceDir, "a.txt");
    fs.writeFileSync(file, "before\n", "utf8");
    await harness.callTool("read_file", { path: "a.txt" });

    const edit = await harness.callTool("edit_file", {
      path: "a.txt",
      old_string: "before",
      new_string: "after",
    });
    assert.equal(edit.isError ?? false, false);
    assert.equal(harness.prompts().length, 0);

    harness.scriptPrompts("Deny", "Deny");
    const cmd = await harness.callTool("run_command", { command: "echo pwned > b.js" });
    assert.equal(cmd.isError, true);
    assert.equal(harness.prompts().length, 1);
    const del = await harness.callTool("delete_file", { path: "a.txt" });
    assert.equal(del.isError, true);
    assert.equal(harness.prompts().length, 2);
    assert.equal(fs.existsSync(file), true);
  });

  const rpc = (url: string, headers: Record<string, string>) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }).then((r) => r.text());

  for (const [label, hubHeaders] of [
    ["directly", {}],
    [
      "through the Hub",
      { "x-ideconnect-hub-secret": "hub-secret-test", "x-ideconnect-project-slug": "p" },
    ],
  ] as const) {
    it(`reports a master token in the URL ${label}, not other tokens`, async () => {
      let calls = 0;
      harness = await McpTestHarness.create({
        hubSecret: "hub-secret-test",
        onPrimaryTokenInUrl: () => calls++,
      });
      const named = await harness.services.auth.createNamedToken("Named", { scope: "full" });
      const bearer = (t: string) => ({ Authorization: `Bearer ${t}`, ...hubHeaders });

      await rpc(`${harness.url}?access_token=${named.token}`, hubHeaders);
      await rpc(harness.url, bearer(harness.token));
      assert.equal(calls, 0);

      await rpc(`${harness.url}?access_token=${harness.token}`, hubHeaders);
      assert.equal(calls, 1);
    });
  }
});
