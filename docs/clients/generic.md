# Connecting Generic MCP Clients to WorkspaceMCP

Last verified: 2026-12-10 (verified against `startMcpHttpServer` HTTP harness).

1. Start WorkspaceMCP in VS Code.
2. Point your MCP client at `http://127.0.0.1:<port>/mcp/core` (or `/mcp/lite` for smaller context windows, `/mcp/full` for all tools).
3. Send `Authorization: Bearer <token>` (or `X-WorkspaceMCP-Token: <token>`).
4. Optional: pass `X-WorkspaceMCP-Session: <id>` to group activity in the Audit Log Viewer.

## Several chats at once

- Give each chat its own token (WorkspaceMCP sidebar -> token manager, or the setup wizard). Grants, read-before-edit checks and undo are tracked per chat.
- Free tunnels (Cloudflare quick tunnel, ephemeral ngrok) get a new address on every restart. WorkspaceMCP warns you when that happens; paste the new address into every chat. A ngrok static domain avoids this.
- To hand errors to a chat, use **WorkspaceMCP: Send Problems to Chat** or **Send Terminal Output to Chat** (command palette, sidebar, or the status bar menu), then paste.
