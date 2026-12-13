export interface ApprovalPromptInput {
  /** Short verb phrase, e.g. "modify", "run a shell command", "permanently delete". */
  what: string;
  /** Path, command, URL… the thing being acted on. */
  target: string;
  risk: "low" | "high";
  /** Chat asking, e.g. "Gemini". */
  client: string;
  /** Extra lines (diff preview, warnings). */
  details?: string[];
  /** Offer "Allow <label> (Session)" as the middle button. */
  sessionLabel?: string;
}

export interface ApprovalPrompt {
  message: string;
  /** Always [Allow, (session), Deny]; first = allow, last = deny. */
  buttons: string[];
  /** High-risk prompts block until answered. */
  modal: boolean;
}

export const ALLOW = "Allow";
export const DENY = "Deny";

/**
 * One consistent approval dialog: who wants what, on which target, how risky, and the same
 * Allow / Allow-for-session / Deny buttons everywhere.
 */
export function buildApprovalPrompt(input: ApprovalPromptInput): ApprovalPrompt {
  const badge = input.risk === "high" ? "HIGH RISK" : "Low risk";
  const lines = [
    `WorkspaceMCP · ${badge}`,
    "",
    `${input.client} wants to ${input.what}:`,
    "",
    input.target,
  ];
  if (input.details?.length) {
    lines.push("", ...input.details);
  }
  lines.push("", "Nothing has been changed yet.");
  const buttons = input.sessionLabel ? [ALLOW, input.sessionLabel, DENY] : [ALLOW, DENY];
  return { message: lines.join("\n"), buttons, modal: input.risk === "high" };
}
