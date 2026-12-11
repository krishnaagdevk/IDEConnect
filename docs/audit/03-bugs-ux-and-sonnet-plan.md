# WorkspaceMCP: bugs, UI/UX fixes, and phased plan for Claude Sonnet

Date: 2026-12-11. Baseline: `tsc` clean, `eslint` clean, 266 tests passing.

The bugs below were found by reading the code. Each has a file reference and a "how it shows up" line. The fixes made earlier in this session (Turbo gating, Turbo queue bypass, known chat origins, chunk-safe redaction, stricter `node --check`/`tsc` policy, Send Problems/Terminal to chat) are **not** listed again.

Note: `docs/audit/01-audit-report.md` and `docs/IMPROVEMENTS.md` are partly stale. Items such as the permissions screen hiding tools and the self-test only checking HTTP status are already fixed in code.

---

## Part 1: Bugs

### A. Several chats on one project (the main goal: Grok + Gemini + ChatGPT in parallel)

| # | Severity | Bug | Where | How it shows up |
|---|---|---|---|---|
| A1 | High | **Read-before-edit tracker is shared by all clients.** One global `ReadTracker`. After Grok reads or edits a file, Gemini can edit it without ever reading it, because the hash Grok recorded counts for Gemini too. | `src/core/appServices.ts:38`, `src/mcp/tools.ts` `assertFileReadIfRequired` and `recordFileChange` | Gemini runs `write_file` from an old mental copy of the file and overwrites Grok's work. No READ_REQUIRED error fires. |
| A2 | High | **No per-file lock between the conflict check and the write.** `writeFileAtomic` reads, compares the hash, then writes. Two clients writing the same file at the same moment can both pass the check. | `src/workspace/filesystem.ts:183-235` | Rare lost update when two chats edit one file at the same time (more likely now that Turbo skips the queue). |
| A3 | High | **`undo_edit` without a path undoes the latest edit by any client.** The edit history is one global stack. | `src/mcp/tools.ts` `undo_edit` (about line 1630), `src/workspace/editing.ts:858` `popLatestBatch` | Gemini says "undo my last change" and silently reverts Grok's edit (with Turbo there is no prompt). |
| A4 | High | **Client identity is lost in stateless mode (the default).** A new MCP server is built per POST. Only the `initialize` request carries `clientInfo`, so every `tools/call` is labelled by token name, or "An AI assistant" when the master token is used. | `src/mcp/server.ts` `handleStatelessPost` (about lines 660-695), `resolveClientLabel` | Prompts, audit log and activity feed cannot tell Grok from Gemini. Per-client pause and deny cooldown hit both. |
| A5 | Medium | **"Allow for this session" grants are shared across all chats that use the same token.** `resolvePrincipalKey` = `tokenId ?? "primary"`, plus the MCP session id, which does not exist in stateless mode. | `src/mcp/server.ts` `resolvePrincipalKey` (about line 236) | A path or command grant you gave Grok also applies to Gemini. |
| A6 | Medium | **Port and process-input session grants never stick in stateless mode.** `allowedLocalPorts` and `trustedProcessInputIds` are fields on `PermissionManager`, which is recreated on every request. | `src/security/permissionManager.ts` (fields near line 84) | With Turbo off, "Allow this port (Session)" and "Allow input to this process (Session)" prompt again on every call. |
| A7 | Medium | **Connected-clients list is always empty in stateless mode.** `listSessions()` only covers stateful sessions. | `src/mcp/server.ts:975`, `src/connectionService.ts:124` | The sidebar can't show which chats are connected right now. |
| A8 | Low | **"Last failed checks" memory is keyed by project root, not client.** | `src/mcp/executionTools.ts:506`, `src/execution/checksRunner.ts:57-58` | `run_checks` "rerun failed only" for Gemini reruns Grok's failures. |
| A9 | Low | **Global limit of 4 concurrent commands with no per-client fairness.** | `src/execution/commandRunner.ts:43`, `config/executionLimitsDefaults.ts:19` | One chat running long tests can starve the others. |

### B. Connection and tunnel

| # | Severity | Bug | Where | How it shows up |
|---|---|---|---|---|
| B1 | High | **Tunnel auto-restart ignores the provider that is actually running.** The health loop calls `restartTunnelOnly`, which reads `public.provider` from config (default `ngrok`). If startup fell back to Cloudflare because no ngrok token is set, the restart throws "ngrok authtoken not configured". | `src/connectionService.ts` `restartTunnelOnly` (about lines 1216-1240) | After a sleep/resume or network blip, the public tunnel dies and never comes back. Chats get "denied/unreachable". |
| B2 | High | **The tunnel URL changes silently.** Cloudflare quick tunnels and ephemeral ngrok produce a new URL on every restart. The code updates `connectorUrl` and only logs it. | `src/connectionService.ts` (about lines 1201-1209 and 1241-1246) | Every connected chat breaks with no warning to you. This is the likely cause of ChatGPT's "MCP server denied access". |
| B3 | Medium | **Hub auth rate limit keys on `X-Forwarded-For` and never prunes.** The first hop is spoofable, so an attacker can dodge the limit, and random values grow `failedAuthByIp` without bound. | `src/hub/hubServer.ts:184-215` | Memory growth or lockout bypass on a public tunnel. |
| B4 | Medium | **Master token accepted in URLs by default** (`mcp.allowPrimaryTokenInUrl` = true). | `package.json`, `src/mcp/server.ts:779` | The master token leaks into proxy logs and browser history. Needs a migration path (see Phase 2). |

### C. Security and data safety

| # | Severity | Bug | Where | How it shows up |
|---|---|---|---|---|
| C1 | High | **zod high-severity advisory** (memory exhaustion). The fix is zod 4, a breaking change. | `package.json` | `npm audit` flags it. |
| C2 | Medium | **Non-atomic fallback write on Windows.** If rename keeps failing, `writeFileAtomic` falls back to `fs.writeFile(abs)`. A crash midway leaves a truncated file. | `src/workspace/filesystem.ts:228-233` | Rare corrupt file on Windows when an antivirus or indexer holds the file. |
| C3 | Low | **`.localhost` hostnames trust the OS resolver** in `http_request`. | `src/execution/httpClient.ts` | A crafted hosts file could point a `.localhost` name off the machine. |
| C4 | Low | **Audit `tokenSessionState` map is never pruned.** | `src/audit/auditEngine.ts:34` | Slow memory growth with many tokens. |

### D. UI behaviour bugs

| # | Severity | Bug | Where | How it shows up |
|---|---|---|---|---|
| D1 | Medium | **Turbo indicator never shows.** `setTurboCountdown` is only ever called with `undefined`, and the 30-minute auto-off described in `docs/audit/tasks/phase-3.md` was never built. | `src/ui/statusBar.ts:29`, `src/connectionService.ts:249,1084` | Nothing on screen says Turbo is on, so it is easy to leave it on forever. |
| D2 | Low | **Tunnel URL in the panel goes stale** with no "changed" badge (ties to B2). | `src/ui/connectorPanel.ts` | You copy the old URL. |

### E. Hygiene

- E1: No `LICENSE`; `package.json` `"license": "LICENSE"` is not a valid SPDX value.
- E2: No `.gitattributes`, so CRLF/LF churn makes diffs unreadable.
- E3: Six copies of the "is path inside root" check. Extract one helper.
- E4: Giant files: `mcp/tools.ts` (2974 lines), `ui/connectorPanel.ts` (2741), `security/permissionManager.ts` (1449), `connectionService.ts` (1439), `mcp/executionTools.ts` (1151).
- E5: Stale audit docs (see the note at the top).

---

## Part 2: UI/UX fixes

1. **Connected-clients card** in the sidebar: each chat (Grok, Gemini, ChatGPT…), its token, last call time, and current tool. Needs A4 and A7.
2. **Turbo indicator** in the status bar: an amber "Turbo ON" item. Clicking it turns Turbo off. Optional auto-off timer (setting: 0 = never).
3. **URL-changed alert**: when the public URL changes, show a notification with "Copy new URL" and a red "URL changed, update your chats" badge in the panel. Recommend an ngrok static domain in the same message.
4. **Health panel**: tunnel state and provider, public URL, tool count per profile, last error, failed-auth count (last 10 min), connected chats.
5. **Per-chat setup wizard**: pick Grok, Gemini, ChatGPT, Claude or Kimi. It creates a per-chat token, shows the exact URL and steps for that chat, then runs a live check.
6. **Consistent approval dialog**: one line saying what, the path or command, a risk badge (low/high), and the same three buttons everywhere: Allow / Allow for this chat / Deny. Today the buttons vary ("Allow Once", "DELETE FILE", "Cancel", "Run once"…).
7. **Client name in every prompt and activity row** (needs A4), for example "Gemini wants to edit src/app.ts".
8. **One "Recover" screen** that brings undo, file history and checkpoints together, with a per-client filter.
9. **Audit viewer**: filter by client, tool, result and time. CSV/JSON export already exists; surface it there.
10. **Clear free-tier guidance**: when the client is Gemini, the panel suggests "one small task per message" and shows a copyable starter prompt.
11. **Problems and terminal sharing** (added this session): also add buttons in the sidebar, not only in the command palette, Problems title bar and terminal context menu.

---

## Part 3: Instructions for Claude Sonnet, phase by phase

### Rules for every phase

- Work on a branch per phase: `fix/phase-N-<short-name>`. Commit at the end of each phase with a clear message.
- Before each phase, read every file you will touch, end to end. Trace the real call flow before editing.
- Keep diffs minimal. No unrelated refactors and no new dependencies unless the phase says so.
- After each phase run all of these and report the exact results:
  - `npm run typecheck`
  - `npm run lint`
  - `npm test`
  - `npm run compile`
- Add one small `node:test` test for each non-trivial fix (pattern: `src/**/*.test.ts`, run under `tsx` with the VS Code stub).
- Do not weaken security: hard deny rules, blocked tools and hard-blocked shell patterns must keep applying even in Turbo.
- Model-facing error text must never mention Turbo Mode (an existing test enforces this).
- If a fix needs a product decision, stop and ask instead of guessing.

### Phase 0: Baseline (about 15 minutes)

1. Commit the current uncommitted work on `main`. It contains the Turbo fixes, chat origins, redaction, command policy and share-to-chat changes.
2. Run the four commands above and record the baseline numbers.
3. Add `.gitattributes` with `* text=auto eol=lf` and renormalise in its own commit (E2), so later diffs stay readable.

### Phase 1: Several chats in parallel (A1–A9)

Goal: Grok, Gemini and ChatGPT can work on one project at once without clobbering each other or sharing grants.

1. **Stable client identity (A4).**
   - In stateless mode, derive the client label per request. Use, in order:
     1. `clientInfo` from `initialize`, cached by token id and MCP session id in a small LRU, with a 6-hour TTL.
     2. The token name.
     3. The `User-Agent` header mapped through `formatMcpClientDisplayName`.
   - Expose a `clientKey` (token id + normalised client name) on the tool context.
2. **Per-client principal (A5).** `resolvePrincipalKey` returns `tokenId:clientKey`, so grants are per chat.
3. **Persistent session grants (A6).** Move `allowedLocalPorts` and `trustedProcessInputIds` out of `PermissionManager` into `AppServices`, keyed by principal (reuse `SessionApprovalStore` if it fits).
4. **Per-client read tracking (A1).**
   - Key `ReadTracker` entries by `principal + path`.
   - `recordFileChange` records the after-hash only for the client that made the edit.
   - Test: client A reads and edits, then client B's `write_file` must fail with READ_REQUIRED.
5. **Per-file write lock (A2).**
   - Add a small async mutex keyed by absolute path, covering the guard read and the write in `writeFileAtomic`, `createFileOnly` and `createFileWithParentsAtomic`.
   - Use a promise chain per key and delete the key when idle.
   - Test: two concurrent writes with the same expected hash; exactly one succeeds and the other gets the conflict error.
6. **Undo scoped to the caller (A3).**
   - Store the client key on each `EditSnapshot`; the `client` field already exists, so check what is recorded.
   - Without a path, `undo_edit` and `redo_edit` pop the latest batch made by the calling client only.
   - The VS Code UI undo (connection service) keeps the global behaviour.
7. **Connected-clients data (A7).** Keep an in-memory `activeClients` map (clientKey to last seen, last tool, token name), updated on each tool call and pruned after 10 minutes idle. Expose it through `getConnectedSessions()` in both modes.
8. **Per-client "last failed" memory (A8).** Key by `root + clientKey`.
9. **Fair command slots (A9).** Keep the global maximum, and add a per-client cap of `max(1, floor(max / 2))` so one chat cannot take all the slots.

Acceptance: new tests for 4, 5 and 6 pass. A manual run with two MCP clients (use `src/testing/mcpHarness.ts` with two different `clientInfo` names) shows separate labels in the audit log.

### Phase 2: Connection reliability (B1–B4, D2)

1. **Restart using the provider that is running (B1).**
   - `restartTunnelOnly` uses `this.publicProvider` (the one actually started), not the configured value.
   - If that fails, try the other provider the same way startup does. Factor out the startup fallback logic into one shared function, `startPublicTunnelWithFallback`, used by both paths.
2. **URL change notification (B2, D2).**
   - After any (re)start, compare the new public URL with the previous one. If it differs:
     - `showWarningMessage("Public URL changed. Update it in your chats.", "Copy new URL")`
     - Set `urlChangedAt` in the panel state and render a red badge until you click Copy.
     - Write an audit entry.
   - In the same message, suggest setting an ngrok static domain.
3. **Hub rate-limit key (B3).**
   - Trust `X-Forwarded-For` / `CF-Connecting-IP` only when the request comes from loopback and a tunnel is active, and take the last hop the tunnel appends, not the first.
   - Prune `failedAuthByIp` entries older than 60 seconds on each write, and cap the map at 10,000 keys.
   - Do not add a global lockout.
4. **Master token in URLs (B4).** Product decision: ask the owner first. Suggested path:
   - Count the requests that use the master token in a URL.
   - If there are none in the last 7 days, show a one-click "Turn off master token in links" button.
   - Otherwise show which client used it and offer "Create a token for this chat".
   - Do not flip the default silently.

Acceptance: a unit test for the shared fallback function using fake providers; a unit test for the URL-change detection; a hub rate-limit test with spoofed headers.

### Phase 3: Security and data safety (C1–C4)

1. **zod 4 (C1).** On its own branch, run `npm i zod@^4` and fix the schema type errors across `src/mcp/*.ts`. Run `npm test` and `npm run test:ci`. Verify that `tools/list` byte sizes still meet the lite-profile test (17 tools, under 17,000 bytes).
2. **Windows fallback write (C2).**
   - Replace the direct `fs.writeFile(abs)` fallback with: copy the original to `abs.bak`, write the new content, remove the `.bak`.
   - Or keep retrying the rename with backoff for up to about 2 seconds, then fail with a clear error instead of writing non-atomically. Prefer the retry.
3. **`.localhost` resolution (C3).** Resolve the name with `dns.lookup` (all addresses) and require every address to be loopback before connecting.
4. **Audit map pruning (C4).** Drop entries idle longer than `SESSION_IDLE_MS` on each access.

### Phase 4: UI/UX (Part 2 items 1–11, D1)

Do these in this order. Each item is one commit.

1. **Turbo status bar item (D1, UX 2).** Show it whenever `isTurboMode()` is true, and refresh it on config change. Add the optional setting `workspacemcp.turbo.autoOffMinutes` (default 0 = never). If set, start a timer when Turbo turns on, show the countdown, and toggle Turbo off when it ends.
2. **Connected-clients card (UX 1, 7).** Read from the Phase 1 `activeClients` data and refresh every 5 seconds while the panel is visible.
3. **URL-changed badge (UX 3).** Wire the Phase 2 state into the panel.
4. **Health panel (UX 4).** A new panel section with tunnel provider and state, URL, tool counts, last error, failed-auth count and clients.
5. **Consistent approval dialog (UX 6).** Introduce one helper, `buildApprovalPrompt({ what, target, risk, client })`. It returns the message and the fixed buttons Allow / Allow for this chat / Deny, with destructive operations still forcing a modal. Migrate every prompt in `permissionManager.ts` to it. Update tests that assert button labels.
6. **Per-chat setup wizard (UX 5).** Extend `src/ui/wizard/`: client pick, create token, show URL and steps (reuse `docs/clients/*.md` text), live check via `probeMcpEndpoint`.
7. **Recover screen (UX 8)** and **audit viewer filters (UX 9).**
8. **Free-tier guidance (UX 10)** and **sidebar buttons for Send Problems / Send Terminal (UX 11).**

Accessibility for every webview change: keyboard reachable, visible focus, `aria-label` on icon buttons, colour never the only signal.

### Phase 5: Hygiene and maintainability (E1–E5)

1. **License (E1).** Ask the owner which license to use, then add the file and fix `package.json`.
2. **One path-containment helper (E3).** Add `isInsideRoot(root, target)` in `src/workspace/security.ts` and replace all six copies. Behaviour must not change; the existing tests cover it.
3. **Split giant files (E4)** with no behaviour change, one commit each:
   - `tools.ts` by tool family (files, edit, history, context).
   - `connectorPanel.ts` into one renderer per screen.
   - `permissionManager.ts` with prompt builders moved out.
4. **Refresh docs (E5).** Mark fixed items in `docs/audit/01-audit-report.md` and `docs/IMPROVEMENTS.md`, and update `docs/clients/*.md` for the new wizard and the URL-change behaviour.

### Definition of done (whole plan)

- All phases merged; typecheck, lint, tests and compile green.
- Manual check: Grok and Gemini connected at once with Turbo on.
  - Both edit different files successfully.
  - Both edit the same file: one gets a conflict or READ_REQUIRED, and nothing is silently lost.
  - The sidebar shows both chats by name.
- Kill the tunnel (or sleep and wake the PC): it comes back on its own, and if the URL changed you are told.
