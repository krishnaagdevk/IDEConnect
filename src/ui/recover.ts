import * as vscode from "vscode";
import type { ConnectionService } from "../connectionService.js";
import { listCheckpoints, previewRestoreCheckpoint, restoreCheckpoint } from "../git/checkpoint.js";

interface RecoverItem extends vscode.QuickPickItem {
  run?: () => Promise<void>;
}

/** One place for every "AI broke something" recovery path: undo, history, review, checkpoints. */
export async function runRecover(service: ConnectionService): Promise<void> {
  const state = service.getPanelState();
  const items: RecoverItem[] = [];

  items.push({ label: "Quick undo", kind: vscode.QuickPickItemKind.Separator });
  items.push({
    label: "$(discard) Undo last AI edit",
    detail: state.lastEditedFile
      ? `Revert ${state.lastEditedFile} (${state.undoableEditCount ?? 1} edit(s) in history)`
      : "No AI edits to undo",
    run: () => service.undoLastEdit(),
  });
  if (state.lastRedoableFile) {
    items.push({
      label: "$(redo) Redo last undone edit",
      detail: `Re-apply ${state.lastRedoableFile}`,
      run: () => service.redoLastEdit(),
    });
  }

  items.push({ label: "Look back", kind: vscode.QuickPickItemKind.Separator });
  items.push({
    label: "$(history) History of the current file",
    detail: "Every version IDEConnect saved for the file you have open",
    run: async () => {
      await vscode.commands.executeCommand("ideconnect.history.showForFile");
    },
  });
  items.push({
    label: "$(diff) Review all AI changes",
    detail: "See what chats changed in this workspace",
    run: async () => {
      await vscode.commands.executeCommand("ideconnect.reviewChanges");
    },
  });
  items.push({
    label: "$(list-flat) Audit log",
    detail: "Which chat did what, and what you allowed or denied",
    run: async () => {
      await vscode.commands.executeCommand("ideconnect.viewAuditLog");
    },
  });

  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const latestCkpt = root ? (await listCheckpoints(root, 1).catch(() => []))[0] : undefined;

  items.push({ label: "Roll back", kind: vscode.QuickPickItemKind.Separator });
  items.push({
    label: "$(archive) Restore a checkpoint…",
    detail: latestCkpt
      ? `Latest: ${latestCkpt.label || latestCkpt.id} (${new Date(latestCkpt.timestamp).toLocaleTimeString()})`
      : "Put the whole workspace back to a saved point (a safety checkpoint is made first)",
    run: () => restoreFromCheckpoint(),
  });

  const picked = await vscode.window.showQuickPick(items, {
    title: "Recover",
    placeHolder: "Something went wrong? Pick how to get back.",
    matchOnDetail: true,
  });
  await picked?.run?.();
}

async function restoreFromCheckpoint(): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    vscode.window.showWarningMessage("Open a workspace folder first.");
    return;
  }
  const checkpoints = await listCheckpoints(root, 20).catch(() => []);
  if (checkpoints.length === 0) {
    vscode.window.showInformationMessage(
      "No checkpoints yet. Ask a chat to create_checkpoint before big changes.",
    );
    return;
  }
  const pick = await vscode.window.showQuickPick(
    checkpoints.map((c) => ({
      label: c.label || c.id,
      description: new Date(c.timestamp).toLocaleString(),
      id: c.id,
    })),
    { title: "Restore which checkpoint?" },
  );
  if (!pick) {
    return;
  }
  const preview = await previewRestoreCheckpoint(root, pick.id);
  const detail = [
    `Files restored: ${preview.restored.length}`,
    `Files changed back: ${preview.modified.length}`,
    `New files removed: ${preview.removed.length}`,
    "",
    'A "before-restore" checkpoint is created first, so you can undo this.',
  ].join("\n");
  const confirm = await vscode.window.showWarningMessage(
    `Restore checkpoint "${pick.label}"?`,
    { modal: true, detail },
    "Restore",
  );
  if (confirm !== "Restore") {
    return;
  }
  const res = await restoreCheckpoint(root, pick.id);
  vscode.window.showInformationMessage(
    `Restored "${pick.label}". Safety checkpoint: ${res.beforeRestoreCheckpointId}.`,
  );
}
