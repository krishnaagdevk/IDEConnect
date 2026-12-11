export interface TurboIndicator {
  text: string;
  tooltip: string;
}

/** Status bar text for Turbo. `remainingMs` is set only when an auto-off timer is running. */
export function turboIndicator(on: boolean, remainingMs?: number): TurboIndicator | undefined {
  if (!on) {
    return undefined;
  }
  if (remainingMs !== undefined && remainingMs > 0) {
    const mins = Math.max(1, Math.ceil(remainingMs / 60_000));
    return {
      text: `$(zap) Turbo ON · ${mins}m`,
      tooltip: `WorkspaceMCP Turbo Mode: no approval prompts. Turns off automatically in ~${mins} min. Click to turn off now.`,
    };
  }
  return {
    text: "$(zap) Turbo ON",
    tooltip:
      "WorkspaceMCP Turbo Mode: AI chats run without approval prompts. Click to turn it off and ask before every change.",
  };
}
