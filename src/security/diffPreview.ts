import { randomUUID } from "node:crypto";
import { createTwoFilesPatch } from "diff";
import * as vscode from "vscode";
import type { DirectoryDeletePreview } from "../workspace/directories.js";
import { isLargeDirectoryTree } from "../workspace/directories.js";

// Diff preview + change/delete summaries used by approval prompts (moved out of permissionManager).

export const diffContent = new Map<string, string>();
let diffEmitter: vscode.EventEmitter<vscode.Uri> | undefined;

export function registerDiffContentProvider(context: vscode.ExtensionContext): void {
  diffEmitter = new vscode.EventEmitter<vscode.Uri>();
  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: diffEmitter.event,
    provideTextDocumentContent(uri: vscode.Uri): string {
      return diffContent.get(uri.toString()) ?? "";
    },
  };
  context.subscriptions.push(
    diffEmitter,
    vscode.workspace.registerTextDocumentContentProvider("workspacemcp-diff", provider),
  );
}

export async function showWriteDiffPreview(
  relativePath: string,
  currentContent: string,
  newContent: string,
): Promise<string[]> {
  const nonce = randomUUID().slice(0, 8);
  const originalUri = vscode.Uri.parse(
    `workspacemcp-diff:original/${nonce}/${encodeURIComponent(relativePath)}`,
  );
  const modifiedUri = vscode.Uri.parse(
    `workspacemcp-diff:modified/${nonce}/${encodeURIComponent(relativePath)}`,
  );

  const keys = [originalUri.toString(), modifiedUri.toString()];
  diffContent.set(keys[0], currentContent);
  diffContent.set(keys[1], newContent);
  diffEmitter?.fire(originalUri);
  diffEmitter?.fire(modifiedUri);

  try {
    await vscode.commands.executeCommand(
      "vscode.diff",
      originalUri,
      modifiedUri,
      `WorkspaceMCP: ${relativePath}`,
      { preserveFocus: true },
    );
  } catch {
    // Best-effort diff editor
  }
  return keys;
}

export async function closeDiffPreviewTabs(keys: string[]): Promise<void> {
  if (keys.length === 0) {
    return;
  }
  const keySet = new Set(keys);
  try {
    const toClose: vscode.Tab[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input = tab.input as
          { original?: vscode.Uri; modified?: vscode.Uri; uri?: vscode.Uri } | undefined;
        const uris = [
          input?.original?.toString(),
          input?.modified?.toString(),
          input?.uri?.toString(),
        ];
        if (uris.some((u) => u && keySet.has(u))) {
          toClose.push(tab);
        }
      }
    }
    if (toClose.length > 0) {
      await vscode.window.tabGroups.close(toClose, true);
    }
  } catch {
    // ignore tab close errors
  }
}

export function formatChangePreview(before: string, after: string): string {
  if (before === after) {
    return "(No line changes detected.)";
  }
  const patch = createTwoFilesPatch("before", "after", before, after, "", "", { context: 2 });
  const rawLines = patch.split(/\r?\n/).slice(4); // skip --- / +++ / === headers
  let added = 0;
  let removed = 0;
  for (const line of rawLines) {
    if (line.startsWith("+")) {
      added++;
    } else if (line.startsWith("-")) {
      removed++;
    }
  }

  const maxShow = 40;
  const shownLines = rawLines.slice(0, maxShow);
  if (rawLines.length > maxShow) {
    shownLines.push("…");
  }
  const summary = `(${removed} line(s) removed, ${added} line(s) added)`;
  return `${summary}\n${shownLines.join("\n")}`;
}

export function formatDeleteDirectoryBody(
  preview: DirectoryDeletePreview,
  clientLabel: string,
): string {
  const header = preview.isEmpty
    ? "WorkspaceMCP — Delete Folder"
    : "WorkspaceMCP — HIGH RISK: DELETE FOLDER";

  if (preview.isEmpty) {
    return [
      header,
      "",
      `${clientLabel} wants to delete:`,
      "",
      preview.relativePath,
      "",
      "The folder is empty.",
      "",
      "The folder has NOT been deleted yet.",
    ].join("\n");
  }

  if (isLargeDirectoryTree(preview)) {
    return [
      header,
      "",
      "Folder:",
      "",
      preview.relativePath,
      "",
      "Contents:",
      "",
      `${preview.fileCount} files`,
      `${preview.directoryCount} directories`,
      "",
      `Estimated deletion: ${preview.totalEntries} filesystem entries`,
      "",
      "Deleting this folder will remove all of its contents.",
      "",
      "This operation cannot be undone by WorkspaceMCP.",
      "",
      "The folder has NOT been deleted yet.",
    ].join("\n");
  }

  const listing = preview.samplePaths.map((p) => p).join("\n");
  const more =
    preview.totalEntries > preview.samplePaths.length
      ? `\n… and ${preview.totalEntries - preview.samplePaths.length} more`
      : "";

  return [
    header,
    "",
    `${clientLabel} wants to delete:`,
    "",
    preview.relativePath,
    "",
    "This folder contains:",
    "",
    listing + more,
    "",
    "Total:",
    `${preview.fileCount} files`,
    `${preview.directoryCount} directories`,
    "",
    "Deleting this folder will remove all of its contents.",
    "",
    "This operation cannot be undone by WorkspaceMCP.",
    "",
    "The folder has NOT been deleted yet.",
  ].join("\n");
}
