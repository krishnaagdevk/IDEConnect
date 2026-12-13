# Connecting Kimi to IDEConnect

1. Start IDEConnect in VS Code. For Kimi Web, use a public HTTPS tunnel and `/mcp/lite`. For Kimi CLI, use `http://127.0.0.1:<port>/mcp/lite`.
2. Authenticate with a dedicated per-connection token (`IDEConnect: Create Client Token`).
3. Run **IDEConnect: Copy agent instructions** -> **Kimi** and paste into Kimi's system prompt/instructions.
4. Start each chat with `start_session` and batch reads with `read_files`.
