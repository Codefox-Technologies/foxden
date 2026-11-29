/**
 * What a visitor reads about a gated item while it is shut (0044; the rooms redesign §2): when it opens, in
 * the words of the step it opens after ("Opens after you accept the terms", "Opens after Ada lets you in"),
 * and whether it is theirs to take now, waiting on someone, or refused. Read from the reader's own gate view.
 */
import type { GateView, StepView } from "./engine";
import { itemOpens } from "./opens";
import type { PreparedDealDocument } from "./steps/deal-document";
import type { PreparedApprover } from "./steps/owner-approval";

/**
 * Whether an item's summary only says when it opens ("Opens once the NDA is accepted."): while the item is shut its
 * status line says that already, in the step's own words, so the summary is left out rather than said twice.
 */
export const restatesOpening = (summary: string | null): boolean =>
  !!summary && /^\s*(?:it\s+|this\s+)?(?:opens?|unlocks?|(?:is\s+|becomes\s+)?available|is\s+shown)\b.*\b(?:once|after|when|until)\b/i.test(summary);

/** The step an item opens after, in this reader's view; null when the gate has no live step. */
export function itemStep(view: GateView, item: { gated: boolean; opensAfterStepId: string | null }): StepView | null {
  const opens = itemOpens(item, view.steps.map((s) => ({ id: s.step.id, kind: s.step.kind })));
  return opens.kind === "after" ? view.steps[opens.at]! : null;
}

/** "Opens after ..." for a step, in its own words: its kind's, or its own heading when its owner set one. */
export function opensAfterWords(step: StepView): string {
  const own = (step.config as { title?: string } | null)?.title;
  if (step.step.kind === "owner-approval") return `Opens after ${(step.prepared as PreparedApprover | null)?.name ?? "the room's owner"} lets you in`;
  if (own) return `Opens after: ${own}`;
  switch (step.step.kind) {
    case "accept-terms":
      return "Opens after you accept the terms";
    case "verify-email":
      return "Opens after you confirm your email address";
    case "answer-questions":
      return "Opens after you answer a few questions";
    case "deal-document": {
      const label = (step.prepared as PreparedDealDocument | null)?.doc?.kindLabel;
      return label ? `Opens after the ${label} is signed` : "Opens after the document is signed";
    }
    case "corsac-sign":
      return "Opens after the document is signed";
    default:
      return "Opens later";
  }
}

export type ShutItem =
  /** Theirs to take now: the step they are on, and the words of the step the item opens after. */
  | { kind: "todo"; current: StepView; words: string; opensWithThis: boolean }
  /** They took it, and someone else decides or signs. */
  | { kind: "waiting"; current: StepView; words: string; on: string | null }
  | { kind: "refused"; words: string }
  /** Could not be confirmed or checked just now, or cannot be taken here: try again later. */
  | { kind: "later"; current: StepView; words: string }
  /** No live step at all: it opens once the room's people open it. */
  | { kind: "nobody" };

/** Where this reader stands with a shut item: what to say, and what (if anything) is theirs to do. */
export function shutItem(view: GateView, item: { gated: boolean; opensAfterStepId: string | null }): ShutItem {
  const step = itemStep(view, item);
  if (!step) return { kind: "nobody" };
  const words = opensAfterWords(step);
  const current = view.current;
  if (!current) return { kind: "later", current: step, words };
  const s = current.state;
  if (s.state === "todo") return { kind: "todo", current, words, opensWithThis: current.step.id === step.step.id };
  if (s.state === "waiting") return { kind: "waiting", current, words, on: s.on };
  if (s.state === "refused") return { kind: "refused", words: "Not opened to you" };
  return { kind: "later", current, words };
}

/** What a visitor waiting on someone is told: who was asked, and that the page opens by itself. */
export function waitingWords(step: StepView, mail: boolean): string {
  const s = step.state;
  const on = s.state === "waiting" ? s.on : null;
  if (step.step.kind === "owner-approval")
    return `${on ?? "The room's owner"} has been asked${mail ? "; you'll get an email, and this page opens by itself" : ", and this page opens by itself once they let you in"}.`;
  return `Waiting on ${on ?? "someone else"}. This page opens by itself once they have.`;
}
