import type { AgentProviderId } from "./createProvider.js";

/**
 * Default models and context sizes per provider. Vendors rename models often: check each
 * provider's current model list and edit this file (or set `ideconnect.agent.model`).
 */
export const DEFAULT_MODELS: Record<AgentProviderId, string> = {
  gemini: "gemini-3-flash-preview",
  claude: "claude-sonnet-5-5",
  "openai-compatible": "gpt-5.4-mini",
  kimi: "kimi-k2.6",
};

export const MODEL_PRESETS: Record<AgentProviderId, string[]> = {
  gemini: ["gemini-3-flash-preview", "gemini-3.1-pro-preview", "gemini-3.1-flash-lite"],
  claude: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
  "openai-compatible": ["gpt-5.4-mini", "gpt-5-mini", "llama3.2"],
  kimi: ["kimi-k2.6", "moonshot-v1-32k", "moonshot-v1-8k"],
};

export const DEFAULT_KIMI_BASE_URL = "https://api.moonshot.ai/v1";

/** Sending more than this per request costs a lot and is rarely useful, so it caps big windows. */
const WINDOW_CAP = 200_000;
const LOCAL_WINDOW = 32_000;

const KNOWN_WINDOWS: Array<[prefix: string, tokens: number]> = [
  ["moonshot-v1-8k", 8_000],
  ["moonshot-v1-32k", 32_000],
  ["moonshot-v1-128k", 128_000],
  ["kimi-k2", 256_000],
  ["claude-", 200_000],
  ["gemini-", 1_000_000],
  ["gpt-5", 400_000],
  ["gpt-4", 128_000],
];

function isLocalUrl(baseUrl: string | undefined): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(baseUrl ?? "");
}

/**
 * Context window to plan around. A value the user set explicitly wins; otherwise the table is
 * used, with 128k when the model is unknown and a smaller default for local servers.
 */
export function contextWindowFor(input: {
  model: string;
  baseUrl?: string;
  explicit?: number;
}): number {
  if (input.explicit && input.explicit > 0) {
    return input.explicit;
  }
  const model = input.model.toLowerCase();
  const hit = KNOWN_WINDOWS.find(([prefix]) => model.startsWith(prefix));
  if (hit) {
    return Math.min(hit[1], WINDOW_CAP);
  }
  return isLocalUrl(input.baseUrl) ? LOCAL_WINDOW : 128_000;
}

/** Value a user set at any level, ignoring the package.json default. */
export function explicitSetting<T>(
  cfg: {
    inspect<V>(
      key: string,
    ): { globalValue?: V; workspaceValue?: V; workspaceFolderValue?: V } | undefined;
  },
  key: string,
): T | undefined {
  const i = cfg.inspect<T>(key);
  return i?.workspaceFolderValue ?? i?.workspaceValue ?? i?.globalValue;
}
