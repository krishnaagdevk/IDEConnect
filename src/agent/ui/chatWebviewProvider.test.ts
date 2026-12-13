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
