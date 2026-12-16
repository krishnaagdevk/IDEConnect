# Client Compatibility Matrix

Recorded per client for IDEConnect MCP profiles (`lite`, `core`, `full`). Blank cells indicate behaviour not yet tested against a live client session.

| Client | Default Profile | Free Plan Allowed? | Date | Profile Tried | Tools Shown | Call Timeout Observed | Approval Behaviour | Notes |
|--------|-----------------|--------------------|------|---------------|-------------|-----------------------|--------------------|-------|
| Claude.ai | `core` | | | | | | | URL-only connector (uses per-connection URL token) |
| ChatGPT | `core` | | | | | | | URL-only connector (uses per-connection URL token) |
| Gemini Web | `lite` | | | | | | | OAuth 2.0 PKCE S256 |
| Grok | `lite` | | | | | | | |
| Kimi | `lite` | | | | | | | |

## Built-in VS Code Agent (Real-Use Check)

| Check / Provider | Date | Model Used | Result | Notes |
|------------------|------|------------|--------|-------|
| VS Code Chat Panel (markdown, `@file`, approvals, todos, undo/keep) | | | | |
| Gemini | | | | |
| Claude | | | | |
| OpenAI-compatible | | | | |
| Kimi | | | | |
