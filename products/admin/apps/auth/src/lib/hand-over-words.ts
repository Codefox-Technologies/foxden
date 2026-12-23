import type { HandOverAnswer, HoldingKind, HoldingsAnswer, LeftReason } from "@codefox/shared/contracts/hand-over.ts";
import type { Moved, NotRead } from "@/modules/hand-over/service";
import { productName } from "@/lib/workspace-products";

/** The hand-over page's words for what a product answered. Counts and kinds only: a product sends no titles. */

const KIND_WORDS: Record<HoldingKind, readonly [one: string, many: string]> = {
  deals: ["open opportunity", "open opportunities"],
  leads: ["open lead", "open leads"],
  tasks: ["open task", "open tasks"],
  booking_links: ["booking link", "booking links"],
  meetings: ["booked meeting still to come", "booked meetings still to come"],
  documents: ["document out for signature", "documents out for signature"],
  callbacks: ["open call-back", "open call-backs"],
  conversations: ["unresolved conversation", "unresolved conversations"],
};

export const NOT_READ_WORDS: Record<NotRead, string> = {
  not_installed: "Not installed on this server.",
  not_connected: "Not connected to Admin.",
  too_old: "Update it, then this page can ask it.",
  no_answer: "It did not answer. Try again in a minute.",
  no_account: "They have no account there.",
};

/** Why a kind stays where it is, as the end of a sentence about it. */
const LEFT_WORDS: Record<LeftReason, string> = {
  guests_would_be_told: "moving one would send its guest a cancellation, so they stay in this person's calendar",
  needs_manager: "only somebody who can manage it there can pass them on, and you have no such account in it",
  not_moved_here: "they are passed on in the product, by anybody who works on them there",
};

const n = (count: number, kind: HoldingKind) => `${count.toLocaleString("en-GB")} ${KIND_WORDS[kind][count === 1 ? 0 : 1]}`;

/** What one product says a person holds: "14 open opportunities, 3 open leads." and what would stay. */
export function heldWords(holdings: HoldingsAnswer["holdings"]): { held: string; notes: string[] } {
  const some = holdings.filter((h) => h.count > 0);
  if (!some.length) return { held: "Nothing to pass on.", notes: [] };
  const notes = some.flatMap((h) => [
    h.left ? `The ${KIND_WORDS[h.kind][1]} are not moved from here: ${LEFT_WORDS[h.left]}.` : null,
    h.private > 0 && !h.left ? `${h.private.toLocaleString("en-GB")} of the ${KIND_WORDS[h.kind][1]} ${h.private === 1 ? "is" : "are"} private and would stay with them.` : null,
  ]).filter((note): note is string => note !== null);
  return { held: `${some.map((h) => n(h.count, h.kind)).join(", ")}.`, notes };
}

/** How many things a hand-over could move: what the button is for. */
export const movable = (holdings: HoldingsAnswer["holdings"]) => holdings.reduce((sum, h) => sum + (h.left ? 0 : h.count - h.private), 0);

function movedWords(moved: HandOverAnswer["moved"]): string {
  const went = moved.filter((m) => m.moved > 0).map((m) => n(m.moved, m.kind));
  const stayed = moved.flatMap((m) => [
    m.private > 0 ? `${n(m.private, m.kind)} stayed, being private` : null,
    m.left > 0 ? `${n(m.left, m.kind)} stayed${m.reason ? `: ${LEFT_WORDS[m.reason]}` : ", refused by the product: open it to see why"}` : null,
  ]).filter((line): line is string => line !== null);
  return [went.length ? `moved ${went.join(", ")}` : "nothing moved", ...stayed].join("; ");
}

/** One sentence per product about what a hand-over did. */
export function resultWords(result: Moved, receiverName: string): string {
  const app = productName(result.app);
  if ("moved" in result) return `${app}: ${movedWords(result.moved)}.`;
  switch (result.notMoved) {
    case "receiver_has_no_account":
    case "unknown_receiver":
      return `${app}: nothing moved. ${receiverName} cannot take work there: they need access to it and to have signed in to it once.`;
    case "no_account":
      return `${app}: nothing to move, they have no account there.`;
    case "no_answer":
      return `${app}: it did not answer, so nothing is known to have moved. Try again in a minute.`;
    case "too_old":
      return `${app}: nothing moved. Update it, then try again.`;
    default:
      return `${app}: nothing moved. ${NOT_READ_WORDS[result.notMoved]}`;
  }
}
