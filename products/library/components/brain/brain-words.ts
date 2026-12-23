/**
 * The full sentences are lib/brain/settings.ts's and lib/brain/moments/registry.ts's, which
 * `describe_brain` answers.
 */
import { inSentence } from "@/components/shell/rail-sections";
import type { MomentId } from "@/lib/brain/moments/registry";
import type { BrainCapability, BrainWords } from "@/lib/brain/settings";

const partySpace = (w: BrainWords) => (w.party ? `${inSentence(w.party)} space` : "space for one outside party");

export interface Lines {
  does: string;
  /** Who can read what it makes once it is on: the fact that makes it a person's choice. */
  who: string;
}

export const PART_LINES: Record<Exclude<BrainCapability, "moments">, (w: BrainWords) => Lines> = {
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
  page: (w) => ({
    does: `Keeps one overview page in each ${partySpace(w)}: where things stand, what was sent, what is open.`,
    who: `Everyone who can open that ${partySpace(w)} can read the overview.`,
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

export const MATCHED_LINES = (w: BrainWords) => ({
  label: "Private calls with a known company",
  does: "Files a call kept private in Arctic too, when someone on it belongs to a company in Fennec.",
  who: `Everyone who can open that company's ${w.space} can read its notes, including people who could not open the call in Arctic.`,
});

export const STAGE_WHO = (w: BrainWords) =>
  `Everyone who can open a ${partySpace(w)} sees each deal's stage and whether it was won or lost, even if Fennec would not show them the deal.`;

/**
 * The notes are read by whoever a new space of the type linked to Fennec companies opens to. `works` is
 * false where no space would be made: no type linked, or one that starts closed to the brain's agent.
 */
export function makeSpacesLines(visibility: string | null, w: BrainWords): Lines & { works: boolean } {
  const does = `When a call names a company with no ${w.space} here, one is made for it and the call is filed there.`;
  if (!visibility) return { does, who: "No space type is linked to Fennec companies yet, so none can be made.", works: false };
  if (visibility === "org") return { does, who: `Everyone in the organisation can open a new ${w.space}, so everyone can read the notes of calls filed there.`, works: true };
  return { does, who: `A new ${w.space} opens only to its members, and the brain's agent is not one of them, so none would be made.`, works: false };
}
