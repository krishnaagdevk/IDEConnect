import { parseCliArgs } from "./args.js";
import { runCli } from "./runner.js";

const HELP_TEXT = `Usage: ideconnect-agent [options] "<task>"

Options:
  --provider <id>         gemini (default), claude, openai-compatible, kimi
  --model <name>          Model override
  --base-url <url>        Base URL for openai-compatible or custom endpoints
  --cwd <dir>             Workspace directory (default: current directory)
  --plan                  Plan mode (read-only; prints the plan and exits)
  --yes, -y               Auto-approve prompts (agent can edit files and run commands)
  --max-iterations <n>    Maximum tool iterations (default: 40)
  --json                  Emit one JSON event per line
  --help, -h              Show this help

API keys must be set in the environment:
  GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, MOONSHOT_API_KEY
`;

async function main(): Promise<void> {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const ac = new AbortController();
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    ac.abort();
  };
  process.on("SIGINT", onSigint);

  try {
    const code = await runCli(args, { signal: ac.signal });
    process.exitCode = interrupted ? 130 : code;
  } catch (err) {
    if (interrupted) {
      process.exitCode = 130;
    } else {
      process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  } finally {
    process.off("SIGINT", onSigint);
  }
}

void main();
