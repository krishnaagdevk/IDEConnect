import { AnthropicProvider } from "./providers/anthropic.js";
import { GeminiProvider } from "./providers/gemini.js";
import { OpenAiCompatibleProvider } from "./providers/openaiCompatible.js";
import { DEFAULT_KIMI_BASE_URL, DEFAULT_MODELS } from "./modelInfo.js";
import type { LlmProvider } from "./types.js";

export type AgentProviderId = "gemini" | "claude" | "openai-compatible" | "kimi";

export const AGENT_SECRET_KEYS: Record<AgentProviderId, string> = {
  gemini: "ideconnect.agent.geminiKey",
  claude: "ideconnect.agent.claudeKey",
  "openai-compatible": "ideconnect.agent.openaiKey",
  kimi: "ideconnect.agent.kimiKey",
};

export interface CreateProviderConfig {
  provider: AgentProviderId;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  maxOutputTokens?: number;
}

export function createAgentProvider(config: CreateProviderConfig): LlmProvider {
  switch (config.provider) {
    case "gemini":
      return new GeminiProvider({
        apiKey: config.apiKey,
        model: config.model,
        baseUrl: config.baseUrl || undefined,
        maxOutputTokens: config.maxOutputTokens,
      });
    case "claude":
      return new AnthropicProvider({
        apiKey: config.apiKey,
        model: config.model,
        baseUrl: config.baseUrl || undefined,
        maxOutputTokens: config.maxOutputTokens,
      });
    case "kimi":
      return new OpenAiCompatibleProvider({
        apiKey: config.apiKey,
        model: config.model || DEFAULT_MODELS.kimi,
        baseUrl: config.baseUrl || DEFAULT_KIMI_BASE_URL,
        maxOutputTokens: config.maxOutputTokens,
      });
    case "openai-compatible":
    default:
      return new OpenAiCompatibleProvider({
        apiKey: config.apiKey,
        model: config.model,
        baseUrl: config.baseUrl || undefined,
        maxOutputTokens: config.maxOutputTokens,
      });
  }
}
