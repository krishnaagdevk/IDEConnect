# Connecting Claude.ai (Web / Projects) to IDEConnect

1. Start IDEConnect in VS Code (`IDEConnect: Start`) and enable a public tunnel (Cloudflare Quick Tunnel or ngrok) if using Claude.ai Web.
2. Open **Settings -> Connectors -> Add custom connector** in Claude.ai and paste the per-connection connector URL or use OAuth.
3. Prefer the `core` profile (`/mcp/core`).
4. Run **IDEConnect: Copy agent instructions** -> **Claude Project** and paste into your Claude Project's custom instructions.
