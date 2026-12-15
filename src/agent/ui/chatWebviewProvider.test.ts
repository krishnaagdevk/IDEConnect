import * as assert from "node:assert/strict";
import { it } from "node:test";
import {
  getRecordedPrompts,
  resetVscodeTestState,
  scriptPromptAnswers,
} from "../../testing/vscodeStub.js";
import { AgentChatWebviewProvider } from "./chatWebviewProvider.js";
import type { ChatViewStateController } from "./chatViewController.js";

it("does not restore a checkpoint while a run is active, even one started mid-confirm", async () => {
  resetVscodeTestState();
  const provider = new AgentChatWebviewProvider(
    {} as never,
    // A restore would fail on this missing folder.
    { workspace: { primary: { root: "no-such-folder" } } } as never,
    {} as never,
  ) as unknown as {
    controller: ChatViewStateController;
    handleRestoreCheckpoint(): Promise<void>;
  };
  const { controller } = provider;
  controller.state.checkpointId = "ckpt";

  controller.startRun("busy");
  await provider.handleRestoreCheckpoint();
  assert.equal(getRecordedPrompts().length, 0);

  controller.endRun();
  controller.state.checkpointId = "ckpt";
  scriptPromptAnswers("Restore");
  const pending = provider.handleRestoreCheckpoint();
  controller.startRun("started during the confirm");
  await pending;
  assert.equal(getRecordedPrompts().length, 1);
  resetVscodeTestState();
});

it("plan mode does not create a checkpoint", async () => {
  resetVscodeTestState();
  const provider = new AgentChatWebviewProvider(
    {
      secrets: {
        async get() {
          return "";
        },
      },
      workspaceState: { async update() {} },
    } as never,
    { workspace: { primary: { root: process.cwd() } } } as never,
    { warn() {} } as never,
  ) as unknown as {
    controller: ChatViewStateController;
    handleUserPrompt(task: string): Promise<void>;
  };
  provider.controller.setPlanMode(true);
  await provider.handleUserPrompt("Make a plan");
  assert.equal(provider.controller.state.checkpointId, undefined);
  resetVscodeTestState();
});

it("handles setModel and fileSearch messages cleanly", async () => {
  resetVscodeTestState();
  const posted: unknown[] = [];
  const provider = new AgentChatWebviewProvider(
    {
      secrets: {
        async get() {
          return "";
        },
      },
      workspaceState: {
        get() {
          return undefined;
        },
        async update() {},
      },
    } as never,
    { workspace: { primary: { root: process.cwd(), rootReal: process.cwd() } } } as never,
    { warn() {} } as never,
  ) as unknown as {
    handleWebviewMessage(msg: Record<string, unknown>): Promise<void>;
    view: { webview: { postMessage(m: unknown): Promise<boolean> } };
  };
  provider.view = {
    webview: {
      async postMessage(m) {
        posted.push(m);
        return true;
      },
    },
  };
  await provider.handleWebviewMessage({
    type: "setModel",
    provider: "claude",
    model: "claude-sonnet-4-20250514",
  });
  await provider.handleWebviewMessage({ type: "fileSearch", query: "package.json" });
  const searchMsg = posted.find((m) => (m as { type?: string }).type === "fileSearchResults") as
    { files?: string[] } | undefined;
  assert.ok(searchMsg?.files?.some((f) => f.includes("package.json")));
  resetVscodeTestState();
});
