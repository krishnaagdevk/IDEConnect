# WorkspaceMCP Security Model

## What an AI chat can do
- Read and search non-sensitive files inside your open VS Code workspace.
- Propose edits, file creations, or git checkpoints (prompting for approval in `ask` mode).
- Run commands and tests. Under the default `workspace-auto`, safe-listed commands run unprompted and others ask first (a check script you trusted stays trusted until its contents change); `ask` prompts for every command; `unrestricted` (Turbo) asks nothing.

## What it cannot do without asking (or at all)
- **Hard-denied paths (`workspacemcp.sensitive.denyPatterns`)**: blocked in every autonomy mode, including `unrestricted` (Turbo).
- **Sensitive files (`.env`, `.ENV`, private keys, `.mcp.json`, etc.)**: prompt in `ask` and `workspace-auto` (the default). Only Turbo skips this prompt.
- **Default autonomy is `workspace-auto`**: file edits apply automatically; commands that are not on the safe list, first-time check scripts, deletes and edits to config files (`package.json`, `.github`, `.vscode`, `.env`) ask first. An unanswered prompt is refused after `workspacemcp.approvalTimeoutMs` (45 s). `ask` prompts for every change. `unrestricted` (Turbo) never prompts, so anyone holding a valid MCP token can then run commands and read/write files in the workspace: keep tokens private and revoke unused ones. `full` is an older name that behaves exactly like `unrestricted`. Blocked tools, hard-denied paths and hard-blocked shell patterns apply in every mode.
- **Deletes & checkpoint/history restores**: prompt, except in Turbo.
- **Outside workspace**: path traversal and symlinks escaping the workspace are blocked.

## Pause and Stop are not a security boundary
The sidebar's Pause and Stop refuse tool calls per chat app and token. A client that changes its reported name gets a new entry, and neither button stops the remote model. To cut off access, revoke the token.

## Approved commands are NOT sandboxed
> **Important:** Any command you approve in `run_command` or `start_process` runs on your computer with your user account's permissions and can reach anything you can.

## Tokens, OAuth, and Tunnels
- Prefer **OAuth (PKCE S256)** over putting a token in a URL.
- Use **per-connection tokens** with the smallest scope needed (`read`, `edit`, or `full`) instead of sharing the primary token.
- Security-sensitive settings (`autonomy`, `turboMode`, `mcp.requireAuth`, `ngrok.enabled`, `cloudflared.path`, `sensitive.*`) are `"scope": "machine"` so a cloned repository's `.vscode/settings.json` cannot weaken your security.
