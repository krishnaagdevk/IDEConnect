import { randomUUID } from "node:crypto";
import type { AgentEvent } from "../agentLoop.js";
import type { LlmMessage, LlmUsage } from "../types.js";

export interface ChatTurnView {
  id: string;
  role: "user" | "assistant";
  text: string;
  toolCalls: Array<{
    id: string;
    name: string;
    argsSummary: string;
    resultSummary?: string;
    isError?: boolean;
    durationMs?: number;
  }>;
}

export interface ChatViewState {
  running: boolean;
  turns: ChatTurnView[];
  totalUsage: LlmUsage;
  rateLimitMessage?: string;
  checkpointId?: string;
  error?: string;
}

const EARLY_END_MESSAGES: Partial<Record<string, string>> = {
  token_budget: 'Stopped: token limit for one message reached. Send "continue" to go on.',
  max_iterations: 'Stopped: step limit for one message reached. Send "continue" to go on.',
  stuck: "Stopped: the agent kept repeating the same step. Tell it what to try instead.",
  repair_limit: "Stopped: too many invalid tool calls in a row. Try rephrasing the request.",
};

/**
 * Pure, VS Code-independent state controller for the WorkspaceMCP Agent chat webview.
 */
export class ChatViewStateController {
  readonly state: ChatViewState = {
    running: false,
    turns: [],
    totalUsage: { inputTokens: 0, outputTokens: 0 },
  };
  /** Earlier turns sent to the model; runAgent updates it in place. */
  readonly history: LlmMessage[] = [];
  private usageBase: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  private abortController: AbortController | undefined;
  private activeAssistantTurn: ChatTurnView | undefined;

  startRun(userTask: string, checkpointId?: string): AbortSignal {
    this.usageBase = { ...this.state.totalUsage };
    this.abortController = new AbortController();
    this.state.running = true;
    this.state.error = undefined;
    this.state.rateLimitMessage = undefined;
    this.state.checkpointId = checkpointId;

    this.state.turns.push({
      id: randomUUID(),
      role: "user",
      text: userTask,
      toolCalls: [],
    });
    this.activeAssistantTurn = {
      id: randomUUID(),
      role: "assistant",
      text: "",
      toolCalls: [],
    };
    this.state.turns.push(this.activeAssistantTurn);
    return this.abortController.signal;
  }

  applyEvent(ev: AgentEvent): void {
    if (!this.activeAssistantTurn) {
      return;
    }
    if (ev.type === "text") {
      this.state.rateLimitMessage = undefined;
      this.activeAssistantTurn.text += ev.delta;
    } else if (ev.type === "tool_start") {
      this.activeAssistantTurn.toolCalls.push({
        id: ev.call.id,
        name: ev.call.name,
        argsSummary: JSON.stringify(ev.call.arguments).slice(0, 140),
      });
    } else if (ev.type === "tool_end") {
      const tc = this.activeAssistantTurn.toolCalls.find((c) => c.id === ev.call.id);
      if (tc) {
        tc.resultSummary = ev.result.slice(0, 200);
        tc.isError = ev.isError;
        tc.durationMs = ev.durationMs;
      }
    } else if (ev.type === "usage") {
      this.state.totalUsage = {
        inputTokens: this.usageBase.inputTokens + ev.totalUsage.inputTokens,
        outputTokens: this.usageBase.outputTokens + ev.totalUsage.outputTokens,
      };
    } else if (ev.type === "rate_limit") {
      this.state.rateLimitMessage = ev.message;
    } else if (ev.type === "done") {
      this.state.rateLimitMessage = undefined;
      this.state.error = EARLY_END_MESSAGES[ev.reason];
    }
  }

  failRun(message: string): void {
    this.state.running = false;
    this.state.error = message;
  }

  /** Only signals the abort; the run stays "running" until endRun() so no second one starts. */
  cancelRun(): void {
    this.abortController?.abort();
    this.abortController = undefined;
  }

  endRun(): void {
    this.state.running = false;
    this.state.rateLimitMessage = undefined;
  }

  reset(): void {
    if (this.state.running) {
      return;
    }
    this.state.turns = [];
    this.state.totalUsage = { inputTokens: 0, outputTokens: 0 };
    this.usageBase = { inputTokens: 0, outputTokens: 0 };
    this.state.error = undefined;
    this.state.checkpointId = undefined;
    this.activeAssistantTurn = undefined;
    this.history.length = 0;
  }
}
