# Connecting Gemini Web / Gems to WorkspaceMCP

1. Start WorkspaceMCP in VS Code with a public HTTPS tunnel.
2. In Gemini, connect your MCP integration using the `/mcp/lite` endpoint (17 tools, compact schemas) and OAuth (PKCE S256).
3. Run **WorkspaceMCP: Copy agent instructions** -> **Gemini Gem** and paste into your Gem instructions.
4. Call `start_session` at the start of every chat.
5. Gemini's free tier allows only a few tool calls per reply. Ask for one small task per message and start a new chat for each task. If Gemini says it "cannot access" your files, its call budget ran out; send a smaller request.
6. Write with `edit_file`, `apply_patch` or `create_file` (the lite tool set has no `write_file`).
