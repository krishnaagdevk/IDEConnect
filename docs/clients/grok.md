# Connecting Grok to IDEConnect

1. Start IDEConnect in VS Code with a public HTTPS tunnel.
2. Add the `/mcp/lite` endpoint in Grok's MCP/connector settings using a per-connection token (`scope: edit` or `full`).
3. Run **IDEConnect: Copy agent instructions** -> **Grok** and paste into Grok custom instructions.
4. Start each chat with `start_session`.
