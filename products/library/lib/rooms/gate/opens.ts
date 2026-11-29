/**
 * When a room item opens (0044, the rooms redesign §4): now, or after a step of the room's gate.
 * A visitor takes the steps in order, so an item that opens after step 2 opens once steps 1 and 2 are done
 * (`itemDecision` in ./engine.ts). Pure, so the owner's screens may import it.
 */

/** The kinds that count as "the NDA": a step whose terms or document a visitor accepts or signs. */
export const NDA_KINDS: readonly string[] = ["accept-terms", "deal-document", "corsac-sign"];
/** The kind "after you approve" is. */
export const APPROVAL_KIND = "owner-approval";

/** What an owner chooses for an item: now, after the NDA, after they approve, or after a step already in the gate. */
export type OpensChoice = "now" | "nda" | "approval" | { stepId: string };

/** A live step as this needs it. */
export interface OpensStep {
  id: string;
  kind: string;
}

export type ItemOpens =
  /** Not gated: open to everyone invited. */
  | { kind: "now" }
  /** Gated, after this live step (its 0-based place in the gate); `named` is false for an item on every step (NULL, or a step since removed). */
  | { kind: "after"; step: OpensStep; at: number; named: boolean; nda: boolean; approval: boolean }
  /** Gated with no live step: locked for everyone, which keeps a room from being ready to share. */
  | { kind: "nobody" };

/** When this item opens, given the room's live steps in order. */
export function itemOpens(item: { gated: boolean; opensAfterStepId: string | null }, steps: readonly OpensStep[]): ItemOpens {
  if (!item.gated) return { kind: "now" };
  if (!steps.length) return { kind: "nobody" };
  const named = item.opensAfterStepId ? steps.findIndex((s) => s.id === item.opensAfterStepId) : -1;
  const at = named < 0 ? steps.length - 1 : named;
  const step = steps[at]!;
  return { kind: "after", step, at, named: named >= 0, nda: NDA_KINDS.includes(step.kind), approval: step.kind === APPROVAL_KIND };
}

/** The owner's words for an item's choice: "Now", or "After: <the step's own title>", the name Access gives it (one name for the lock). */
export function opensWords(opens: ItemOpens, title: (step: OpensStep) => string): string {
  if (opens.kind === "now") return "Now";
  if (opens.kind === "nobody") return "Locked for everyone";
  return `After: ${title(opens.step)}`;
}
