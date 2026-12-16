import { randomUUID } from "node:crypto";
import type { AgentEvent } from "../agentLoop.js";
import { buildSnapshot, type ConversationSnapshot } from "../conversationStore.js";
import type { LlmMessage, LlmUsage } from "../types.js";

const EDIT_TOOLS = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "apply_and_verify",
  "create_file",
  "insert_lines",
  "replace_range",
  "replace_symbol",
  "format_file",
  "restore_file_version",
]);

export interface ChatTurnView {
  id: string;
  role: "user" | "assistant";
  text: string;
  checkpointId?: string;
  changedFiles?: string[];
  toolCalls: Array<{
    id: string;
    name: string;
    argsSummary: string;
    filePath?: string;
    resultSummary?: string;
    isError?: boolean;
    durationMs?: number;
  }>;
}

export interface PendingQuestion {
  id: string;
  question: string;
  options: string[];
}

export interface PendingApproval {
  id: string;
  operation: string;
  target: string;
  message: string;
  items: string[];
}

export interface ChatViewState {
  running: boolean;
  turns: ChatTurnView[];
  todos: string[];
  queuedMessages: Array<{ id: string; text: string }>;
  totalUsage: LlmUsage;
  contextTokens?: number;
  contextWindowTokens?: number;
  rateLimitMessage?: string;
  checkpointId?: string;
  error?: string;
  planMode: boolean;
  awaitingPlanApproval: boolean;
  pendingQuestion?: PendingQuestion;
  pendingApproval?: PendingApproval;
}

const EARLY_END_MESSAGES: Partial<Record<string, string>> = {
  token_budget: 'Stopped: token limit for one message reached. Send "continue" to go on.',
  max_iterations: 'Stopped: step limit for one message reached. Send "continue" to go on.',
  stuck: "Stopped: the agent kept repeating the same step. Tell it what to try instead.",
  repair_limit: "Stopped: too many invalid tool calls in a row. Try rephrasing the request.",
  unverified:
    "Stopped: the checks still fail after the agent's last edit. Review the changes before relying on them.",
  checks_denied: "Stopped: checks were not allowed by the user.",
};

/**
 * Pure, VS Code-independent state controller for the IDEConnect Agent chat webview.
 */
export class ChatViewStateController {
  readonly state: ChatViewState = {
    running: false,
    turns: [],
    todos: [],
    queuedMessages: [],
    totalUsage: { inputTokens: 0, outputTokens: 0 },
    planMode: false,
    awaitingPlanApproval: false,
  };
  /** Earlier turns sent to the model; runAgent updates it in place. */
  readonly history: LlmMessage[] = [];
  private usageBase: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  private abortController: AbortController | undefined;
  private activeAssistantTurn: ChatTurnView | undefined;
  private activeRunPlanMode = false;
  private questionResolver: ((answer: string) => void) | undefined;
  private approvalResolver: ((choice: string | undefined) => void) | undefined;

  startRun(userTask: string, checkpointId?: string): AbortSignal {
    this.usageBase = { ...this.state.totalUsage };
    this.abortController = new AbortController();
    this.state.running = true;
    this.state.error = undefined;
    this.state.rateLimitMessage = undefined;
    this.state.checkpointId = checkpointId;
    this.state.awaitingPlanApproval = false;
    this.activeRunPlanMode = this.state.planMode;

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
      checkpointId,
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
    } else if (ev.type === "todos") {
      this.state.todos = [...ev.todos];
    } else if (ev.type === "text_reset") {
      const turn = this.activeAssistantTurn;
      turn.text = turn.text.slice(0, Math.max(0, turn.text.length - ev.discarded));
    } else if (ev.type === "tool_start") {
      const rawPath = ev.call.arguments.path ?? ev.call.arguments.file;
      this.activeAssistantTurn.toolCalls.push({
        id: ev.call.id,
        name: ev.call.name,
        argsSummary: JSON.stringify(ev.call.arguments).slice(0, 140),
        filePath: typeof rawPath === "string" ? rawPath : undefined,
      });
    } else if (ev.type === "tool_end") {
      const tc = this.activeAssistantTurn.toolCalls.find((c) => c.id === ev.call.id);
      if (tc) {
        tc.resultSummary = ev.result.slice(0, 200);
        tc.isError = ev.isError;
        tc.durationMs = ev.durationMs;
      }
      if (!ev.isError && EDIT_TOOLS.has(ev.call.name)) {
        const rawPath = ev.call.arguments.path ?? ev.call.arguments.file;
        if (typeof rawPath === "string" && rawPath) {
          this.activeAssistantTurn.changedFiles ??= [];
          if (!this.activeAssistantTurn.changedFiles.includes(rawPath)) {
            this.activeAssistantTurn.changedFiles.push(rawPath);
          }
        }
      }
    } else if (ev.type === "usage") {
      this.state.totalUsage = {
        inputTokens: this.usageBase.inputTokens + ev.totalUsage.inputTokens,
        outputTokens: this.usageBase.outputTokens + ev.totalUsage.outputTokens,
      };
      if (ev.contextTokens !== undefined) {
        this.state.contextTokens = ev.contextTokens;
      }
      if (ev.contextWindowTokens !== undefined) {
        this.state.contextWindowTokens = ev.contextWindowTokens;
      }
    } else if (ev.type === "rate_limit") {
      this.state.rateLimitMessage = ev.message;
    } else if (ev.type === "done") {
      this.state.rateLimitMessage = undefined;
      this.state.error = EARLY_END_MESSAGES[ev.reason];
      if (ev.reason === "stop" && this.activeRunPlanMode) {
        this.state.awaitingPlanApproval = true;
      }
    }
  }

  failRun(message: string): void {
    this.state.running = false;
    this.state.error = message;
  }

  setActiveCheckpoint(id: string): void {
    this.state.checkpointId = id;
    if (this.activeAssistantTurn) {
      this.activeAssistantTurn.checkpointId = id;
    }
  }

  markFileKept(turnId: string, filePath: string): void {
    const turn = this.state.turns.find((t) => t.id === turnId);
    if (!turn?.changedFiles) {
      return;
    }
    turn.changedFiles = turn.changedFiles.filter((f) => f !== filePath);
  }

  queueMessage(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    this.state.queuedMessages.push({ id: randomUUID(), text: trimmed });
  }

  removeQueuedMessage(id: string): void {
    this.state.queuedMessages = this.state.queuedMessages.filter((m) => m.id !== id);
  }

  drainQueuedMessages(): string[] {
    if (this.state.queuedMessages.length === 0) {
      return [];
    }
    const items = this.state.queuedMessages.splice(0, this.state.queuedMessages.length);
    for (const item of items) {
      this.state.turns.push({
        id: randomUUID(),
        role: "user",
        text: item.text,
        toolCalls: [],
      });
      this.activeAssistantTurn = {
        id: randomUUID(),
        role: "assistant",
        text: "",
        checkpointId: this.state.checkpointId,
        toolCalls: [],
      };
      this.state.turns.push(this.activeAssistantTurn);
    }
    return items.map((i) => i.text);
  }

  askUser(question: string, options: string[]): Promise<string> {
    const id = randomUUID();
    this.state.pendingQuestion = { id, question, options: options.slice(0, 4) };
    return new Promise<string>((resolve) => {
      this.questionResolver = resolve;
    });
  }

  answerQuestion(id: string, answer: string): void {
    if (this.state.pendingQuestion?.id !== id) {
      return;
    }
    this.state.pendingQuestion = undefined;
    const resolve = this.questionResolver;
    this.questionResolver = undefined;
    resolve?.(answer);
  }

  requestApproval(req: {
    operation: string;
    target: string;
    message: string;
    items: string[];
  }): Promise<string | undefined> {
    const id = randomUUID();
    this.state.pendingApproval = { id, ...req };
    return new Promise<string | undefined>((resolve) => {
      this.approvalResolver = resolve;
    });
  }

  resolveApproval(id: string, choice: string | undefined): void {
    if (this.state.pendingApproval?.id !== id) {
      return;
    }
    this.state.pendingApproval = undefined;
    const resolve = this.approvalResolver;
    this.approvalResolver = undefined;
    resolve?.(choice);
  }

  /** Only signals the abort; the run stays "running" until endRun() so no second one starts. */
  cancelRun(): void {
    this.abortController?.abort();
    this.abortController = undefined;
    if (this.questionResolver) {
      const resolve = this.questionResolver;
      this.questionResolver = undefined;
      this.state.pendingQuestion = undefined;
      resolve("Cancelled");
    }
    if (this.approvalResolver) {
      const resolve = this.approvalResolver;
      this.approvalResolver = undefined;
      this.state.pendingApproval = undefined;
      resolve(undefined);
    }
  }

  endRun(): void {
    this.state.running = false;
    this.state.rateLimitMessage = undefined;
    this.state.pendingQuestion = undefined;
    this.state.pendingApproval = undefined;
    this.questionResolver = undefined;
    this.approvalResolver = undefined;
  }

  setPlanMode(enabled: boolean): void {
    if (this.state.running) {
      return;
    }
    this.state.planMode = enabled;
  }

  approvePlan(): void {
    if (this.state.running) {
      return;
    }
    this.state.planMode = false;
    this.state.awaitingPlanApproval = false;
  }

  snapshot(): ConversationSnapshot {
    return buildSnapshot({
      turns: this.state.turns,
      history: this.history,
      totalUsage: this.state.totalUsage,
      checkpointId: this.state.checkpointId,
      planMode: this.state.planMode,
    });
  }

  /** Loads a saved conversation. Does nothing while a run is active. */
  restore(snap: ConversationSnapshot): void {
    if (this.state.running) {
      return;
    }
    this.state.turns = snap.turns;
    this.state.totalUsage = { ...snap.totalUsage };
    this.usageBase = { ...snap.totalUsage };
    this.state.checkpointId = snap.checkpointId;
    if (snap.planMode !== undefined) {
      this.state.planMode = snap.planMode;
    }
    this.state.awaitingPlanApproval = false;
    this.state.error = undefined;
    this.activeAssistantTurn = undefined;
    this.history.splice(0, this.history.length, ...snap.history);
  }

  reset(): void {
    if (this.state.running) {
      return;
    }
    this.state.turns = [];
    this.state.todos = [];
    this.state.queuedMessages = [];
    this.state.totalUsage = { inputTokens: 0, outputTokens: 0 };
    this.state.contextTokens = undefined;
    this.state.contextWindowTokens = undefined;
    this.usageBase = { inputTokens: 0, outputTokens: 0 };
    this.state.error = undefined;
    this.state.checkpointId = undefined;
    this.state.awaitingPlanApproval = false;
    this.activeAssistantTurn = undefined;
    this.history.length = 0;
  }
}
