import * as vscode from "vscode";
import { turboIndicator } from "./turboIndicator.js";
import { PermissionManager } from "../security/permissionManager.js";

export type ConnectionStatus =
  "connected" | "local" | "connecting" | "reconnecting" | "stopped" | "error";

export class StatusBarController {
  private readonly item: vscode.StatusBarItem;
  private readonly approvalItem: vscode.StatusBarItem;
  private readonly turboItem: vscode.StatusBarItem;
  private readonly unsubscribeApprovals: () => void;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = "workspacemcp.statusMenu";
    this.approvalItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 101);
    this.approvalItem.command = "workspacemcp.showConnector";
    this.approvalItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    this.turboItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 102);
    this.turboItem.command = "workspacemcp.toggleTurboMode";
    this.turboItem.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    this.unsubscribeApprovals = PermissionManager.onPendingApprovalCountChange((count) => {
      this.setPendingApprovals(count);
    });
    this.setPendingApprovals(PermissionManager.getPendingApprovalCount());
    this.setStatus("stopped");
  }

  /** Shows "Turbo ON" (with a countdown when auto-off is set), or hides the item. */
  setTurbo(on: boolean, remainingMs?: number): void {
    const ind = turboIndicator(on, remainingMs);
    if (!ind) {
      this.turboItem.hide();
      return;
    }
    this.turboItem.text = ind.text;
    this.turboItem.tooltip = ind.tooltip;
    this.turboItem.show();
  }

  setPendingApprovals(count: number): void {
    if (count <= 0) {
      this.approvalItem.hide();
      return;
    }
    const noun = count === 1 ? "approval" : "approvals";
    this.approvalItem.text = `$(bell) ${count} ${noun} waiting`;
    this.approvalItem.tooltip = `WorkspaceMCP: ${count} ${noun} waiting for your decision`;
    this.approvalItem.show();
  }

  setCommand(command: string): void {
    this.item.command = command;
  }

  setStatus(status: ConnectionStatus, detail?: string): void {
    switch (status) {
      case "connected":
        this.item.text = "$(plug) WorkspaceMCP: Public";
        this.item.tooltip = detail
          ? `WorkspaceMCP: Public (${detail})\nClick for options`
          : "WorkspaceMCP is running (Public via ngrok)\nClick for options";
        this.item.backgroundColor = undefined;
        break;
      case "local":
        this.item.text = "$(plug) WorkspaceMCP: Local";
        this.item.tooltip = detail
          ? `WorkspaceMCP: Localhost (${detail})\nClick for options`
          : "WorkspaceMCP is running (Localhost)\nClick for options";
        this.item.backgroundColor = undefined;
        break;
      case "connecting":
        this.item.text = "$(sync~spin) WorkspaceMCP: Connecting…";
        this.item.tooltip = detail ?? "WorkspaceMCP is starting…";
        this.item.backgroundColor = undefined;
        break;
      case "reconnecting":
        this.item.text = "$(sync~spin) WorkspaceMCP: Reconnecting…";
        this.item.tooltip = detail ?? "WorkspaceMCP tunnel is reconnecting…";
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
        break;
      case "error":
        this.item.text = "$(error) WorkspaceMCP: Error";
        this.item.tooltip = detail
          ? `WorkspaceMCP: ${detail}\nClick for options`
          : "WorkspaceMCP error\nClick for options";
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
        break;
      case "stopped":
      default:
        this.item.text = "$(circle-slash) WorkspaceMCP: Stopped";
        this.item.tooltip = "WorkspaceMCP is stopped\nClick to start";
        this.item.backgroundColor = undefined;
        break;
    }
    this.item.show();
  }

  dispose(): void {
    this.unsubscribeApprovals();
    this.turboItem.dispose();
    this.approvalItem.dispose();
    this.item.dispose();
  }
}
