/**
 * Settings, Brain's short words (display only): for each part and moment, one line for what it does and one for who
 * can read what it makes, in the organisation's words for its spaces. The full sentences stay where they were
 * (lib/brain/settings.ts, lib/brain/moments/registry.ts, lib/brain/listen/*, each card), shown word for word under each
 * part's More, and `describe_brain` returns them unchanged.
 */
import { inSentence } from "@/components/shell/rail-sections";
import type { MomentId } from "@/lib/brain/moments/registry";
import type { BrainCapability, BrainWords } from "@/lib/brain/settings";

/** The space one overview page is kept in: the type's own noun where it is for one outside party. */
const partySpace = (w: BrainWords) => (w.party ? `${inSentence(w.party)} space` : "space for one outside party");

export interface Lines {
  /** What it does, in one line. */
  does: string;
  /** Who can read what it makes once it is on: the fact that makes it a person's choice. */
  who: string;
}

export const PART_LINES: Record<BrainCapability, (w: BrainWords) => Lines> = {
  listen: (w) => ({
    does: `Turns each call shared in Arctic into a notes page in its ${w.space}.`,
    who: `Everyone who can open that ${w.space} can read the notes. Transcripts stay in Arctic.`,
  }),
  followup: () => ({
    does: "Drafts a reply when a reader asks a question in a room or reads all of it.",
    who: "Only the room's people see a draft. Vulpes never sends one.",
  }),
  brief: (w) => ({
    does: `Writes a briefing page in the ${w.space} before a meeting, or when someone asks.`,
    who: `Everyone who can open that ${w.space} can read the briefing.`,
  }),
  garden: () => ({
    does: "Tidies each space on a schedule: mends links, links lonely pages, suggests fixes.",
    who: "Nobody gains access to anything: it works inside each space as it is.",
  }),
  page: (w) => ({
    does: `Keeps one overview page in each ${partySpace(w)}: where things stand, what was sent, what is open.`,
    who: `Everyone who can open that ${partySpace(w)} can read the overview.`,
  }),
  moments: () => ({
    does: "Acts when something happens in another app: a document signed, a deal moving, a phone call ending.",
    who: "Each one below says who can read what it files.",
  }),
};

export const MOMENT_LINES: Record<MomentId, (w: BrainWords) => Lines> = {
  "corsac-signed": (w) => ({
    does: `Files the signed copy of a document a room sent for signature in that room's ${w.space}.`,
    who: `Everyone who can open that ${w.space} can read the signed copy, even without access in Corsac.`,
  }),
  "fennec-stage": (w) => ({
    does: "Updates the overview page when a deal moves stage in Fennec, and notes the day a deal is won.",
    who: `Everyone who can open that ${w.space} sees which deals are won and when, even if Fennec would not show them the deal.`,
  }),
  "cape-calls": (w) => ({
    does: `Files the notes of each customer phone call from Cape in that customer's ${w.space}.`,
    who: `Everyone who can open that ${w.space} can read the call's notes, even without access in Cape.`,
  }),
};

/** What a moment waits for, as the summary says it; the moment's own full sentence (`momentViews`) is under its More. */
export const MOMENT_WAIT_SHORT = {
  "not-paired": () => "Foxden Admin is not connected, so no events arrive.",
  "not-linked": (product: string) => `${product} is not connected to Vulpes.`,
  "needs-part": (page: string) => `It needs ${page} on, showing the deal's stage.`,
  "needs-calls": (part: string) => `It needs ${part} on.`,
  "not-delivered": () => "Foxden Admin is not delivering its events yet.",
  identity: () => "No agent is named for the brain.",
} as const;

/** Which calls arrive (call notes' `calls`): the two choices, short. */
export const CALL_CHOICE_LINES = {
  shared: { label: "Calls shared with the organisation", does: "Only calls shared with the whole organisation in Arctic.", who: "A call kept private in Arctic never leaves it." },
  matched: (w: BrainWords) => ({
    label: "Every call matched to a company",
    does: "Also private calls with someone Fennec files under a company.",
    who: `Everyone who can open that company's ${w.space} can read their notes, including people who could not open the call in Arctic.`,
  }),
} as const;

/** Why a run stopped or failed, in words: the model's failure where there was one, else its reason. */
export function runReasonWords(reason: string | null, aiFailure: string | null, failureWords: Record<string, string>): string | null {
  if (aiFailure && failureWords[aiFailure]) return failureWords[aiFailure]!;
  if (!reason) return null;
  return RUN_REASON_WORDS[reason] ?? reason.replace(/-/g, " ");
}

const RUN_REASON_WORDS: Record<string, string> = {
  cap: "it reached its most steps for one run",
  "ai-off": "AI is off",
  identity: "it had no agent to act as",
  "fennec-unreachable": "Fennec could not be reached",
  "fennec unreachable": "Fennec could not be reached",
  "ai-limited": "Foxden Admin's limit for AI was reached",
};

/** "Show the deal's stage" (overview pages' `showStage`): who sees it once on. */
export const STAGE_WHO = (w: BrainWords) =>
  `Everyone who can open a ${partySpace(w)} sees each deal's stage and whether it was won or lost, even if Fennec would not show them the deal.`;

/**
 * "A space for a company with none" (call notes' `makeSpaces`): what it does, and who can read the notes filed in a
 * space it makes, which is whoever a new space of the type linked to Fennec companies opens to. `works` is false where
 * no space would be made (no type linked, or one that starts closed to the brain's agent).
 */
export function makeSpacesLines(visibility: string | null, w: BrainWords): Lines & { works: boolean } {
  const does = `When a call names a company with no ${w.space} here, the brain makes one for it and files the call there.`;
  if (!visibility) return { does, who: "No space type is linked to Fennec companies yet, so none can be made.", works: false };
  if (visibility === "org") return { does, who: `Everyone in the organisation can open a new ${w.space}, so everyone can read the notes of calls filed there.`, works: true };
  return { does, who: `A new ${w.space} opens only to its members, and the brain's agent is not one of them, so none would be made.`, works: false };
}
