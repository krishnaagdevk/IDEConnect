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
      tooltip: `WorkspaceMCP Turbo Mode: no approval prompts. Turns off automatically in ~${mins} min. Click to turn it off.`,
    };
  }
  return {
    text: "$(zap) Turbo ON",
    tooltip:
      "WorkspaceMCP Turbo Mode: AI chats run without approval prompts. Click to turn it off.",
  };
}

/** Level to restore when Turbo goes off: the user's old `ask`, otherwise the default. */
export function turboOffLevel(saved: string | undefined): "ask" | "workspace-auto" {
  return saved === "ask" ? "ask" : "workspace-auto";
}

/** One-time notice for users who set up WorkspaceMCP back when the default was "no prompts". */
export function shouldShowAutonomyNotice(s: {
  explicitlySet: boolean;
  legacyTurbo: boolean;
  completedSetup: boolean;
  alreadyHandled: boolean;
}): boolean {
  return s.completedSetup && !s.explicitlySet && !s.legacyTurbo && !s.alreadyHandled;
}
