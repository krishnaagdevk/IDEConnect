import type { AgentProviderId } from "../agent/createProvider.js";

export interface CliArgs {
  provider: AgentProviderId;
  model?: string;
  baseUrl?: string;
  cwd: string;
  plan: boolean;
  yes: boolean;
  allowChecks?: boolean;
  continueLast?: boolean;
  maxIterations: number;
  json: boolean;
  help?: boolean;
  task: string;
}

const VALID_PROVIDERS = new Set<AgentProviderId>(["gemini", "claude", "openai-compatible", "kimi"]);

const ENV_VAR_BY_PROVIDER: Record<AgentProviderId, string> = {
  gemini: "GEMINI_API_KEY",
  claude: "ANTHROPIC_API_KEY",
  "openai-compatible": "OPENAI_API_KEY",
  kimi: "MOONSHOT_API_KEY",
};

export function parseCliArgs(argv: string[], options: { allowEmptyTask?: boolean } = {}): CliArgs {
  let provider: AgentProviderId = "gemini";
  let model: string | undefined;
  let baseUrl: string | undefined;
  let cwd = process.cwd();
  let plan = false;
  let yes = false;
  let allowChecks = false;
  let continueLast = false;
  let maxIterations = 40;
  let json = false;
  let help = false;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--plan") {
      plan = true;
    } else if (arg === "--yes" || arg === "-y") {
      yes = true;
    } else if (arg === "--allow-checks") {
      allowChecks = true;
    } else if (arg === "--continue" || arg === "-c") {
      continueLast = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--provider") {
      const val = argv[++i];
      if (!val || !VALID_PROVIDERS.has(val as AgentProviderId)) {
        throw new Error(
          `Invalid --provider "${val ?? ""}". Expected one of: gemini, claude, openai-compatible, kimi.`,
        );
      }
      provider = val as AgentProviderId;
    } else if (arg === "--model") {
      model = argv[++i];
      if (!model) {
        throw new Error("Missing value for --model.");
      }
    } else if (arg === "--base-url") {
      baseUrl = argv[++i];
      if (!baseUrl) {
        throw new Error("Missing value for --base-url.");
      }
    } else if (arg === "--cwd") {
      cwd = argv[++i];
      if (!cwd) {
        throw new Error("Missing value for --cwd.");
      }
    } else if (arg === "--max-iterations") {
      const raw = argv[++i];
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`Invalid --max-iterations "${raw ?? ""}".`);
      }
      maxIterations = n;
    } else if (arg === "--api-key" || arg === "--key") {
      throw new Error(
        "API keys cannot be passed as CLI arguments. Set GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or MOONSHOT_API_KEY in the environment.",
      );
    } else if (arg.startsWith("-") && arg !== "-") {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const task = positional.join(" ").trim();
  if (!help && !options.allowEmptyTask && !task) {
    throw new Error("Missing task description. Run with --help for usage.");
  }

  return {
    provider,
    model,
    baseUrl,
    cwd,
    plan,
    yes,
    allowChecks,
    continueLast,
    maxIterations,
    json,
    help,
    task,
  };
}

export function resolveCliApiKey(
  provider: AgentProviderId,
  env: Record<string, string | undefined>,
  baseUrl?: string,
): string {
  const envVar = ENV_VAR_BY_PROVIDER[provider];
  const key = env[envVar]?.trim() ?? "";
  if (key) {
    return key;
  }
  if (provider === "openai-compatible" && baseUrl) {
    return "";
  }
  throw new Error(`Missing API key: set ${envVar} in the environment.`);
}

export function exitCodeForReason(reason: string): number {
  return reason === "stop" ? 0 : 1;
}
