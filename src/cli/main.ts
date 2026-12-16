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
  --allow-checks          Approve only the project's detected check scripts
  --continue, -c          Resume the last conversation for this folder
  --max-iterations <n>    Maximum tool iterations (default: 40)
  --json                  Emit one JSON event per line
  --help, -h              Show this help

Pass "-" or pipe stdin when no task argument is given.

API keys must be set in the environment:
  GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, MOONSHOT_API_KEY
`;

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main(): Promise<void> {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2), { allowEmptyTask: !process.stdin.isTTY });
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  if ((!args.task || args.task === "-") && !process.stdin.isTTY) {
    args.task = await readStdinText();
  }
  if (!args.task || args.task === "-") {
    process.stderr.write("Missing task description. Run with --help for usage.\n");
    process.exitCode = 1;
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
