/**
 * Moments (H11): the brain hearing the suite's events. One moment per event kind, each an option of
 * the brain's `moments` part, off where no admin chose, whatever the part's own default; an organisation made from
 * starts with each chosen on (../automatic.ts). A moment's handler
 * runs in the delivery lane (./dispatch.ts), reads the state again (an event is a hint, never the state) and acts
 * through Library's own rights.
 *
 * Adding a moment: an entry here with its handler, its words, and the product it needs linked; its event type in
 * `SUITE_EVENT_CATALOGUE` first. What it files it must be able to withdraw by its own record, never by its words.
 */
import type { SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { capePeer, corsac, fennecPeer, type Env } from "@/lib/config/env";
import type { BrainWords } from "../settings";

export const MOMENT_IDS = ["corsac-signed", "fennec-stage", "cape-calls"] as const;
export type MomentId = (typeof MOMENT_IDS)[number];

export interface MomentInfo {
  /** The suite event it hears: one moment per event kind. */
  type: SuiteEventType;
  /** What a screen calls it. */
  name: string;
  /** One sentence: what it does, in the organisation's words for its spaces. */
  what: (w: BrainWords) => string;
  /** Who reads what it files, said where it is switched on: never less than what happens. */
  reads: (w: BrainWords) => string | null;
  /** The product it reads from, as a screen names it, and whether Library is linked to it on this box. */
  needs: { product: string; linked: (e: Env) => boolean; words: string };
  /**
   * The event that takes back what it filed, heard whatever the switch says while anything it filed is held (a
   * deletion is never switched off): `cape.call.deleted` for phone calls (./cape.ts).
   */
  withdrawnBy?: SuiteEventType;
}

export const MOMENTS: Record<MomentId, MomentInfo> = {
  "corsac-signed": {
    type: "corsac.document.completed",
    name: "Signed documents filed",
    what: (w) => `When a document a room sent for signature is signed in Corsac, its signed copy becomes a file page in that room's ${w.space}, noted with the day it was signed.`,
    reads: (w) => `Every reader of that ${w.space} can read the signed copy, including people who cannot open it in Corsac. A document Corsac voids or deletes later is taken out again.`,
    needs: { product: "Corsac", linked: (e) => !!corsac(e), words: "Vulpes is not connected to Corsac, so it cannot fetch a signed copy. In Foxden Admin, open Server, Products and choose Connect the products." },
  },
  "fennec-stage": {
    type: "fennec.deal.stage_changed",
    name: "Deal stage changes",
    what: (w) =>
      `When a deal moves to another stage in Fennec, the overview page of its company's ${w.space} is kept again, with the stage as Fennec says it now; when the deal is won, a Delivery section starts there with the deal and the day it was won. A page that names no deal of its own takes the name and stage of the company's deal that moved. It needs ${w.party ? `${w.party} pages` : "Overview pages"} on, showing the deal's stage, and never makes a space.`,
    reads: (w) =>
      `Every reader of that ${w.space} reads which deals are won, and the day each was won, beside the stage its overview page already shows them; and, on a page that named no deal, the name and stage of the company's deal that moved.`,
    needs: { product: "Fennec", linked: (e) => !!fennecPeer(e), words: "Vulpes is not paired with Fennec (LIBRARY_FENNEC_SECRET and Fennec's origin)." },
  },
  "cape-calls": {
    type: "cape.call.ended",
    name: "Phone calls filed",
    what: (w) =>
      `When a customer phone call ends in Cape and its notes are written, the call's outcome, the agent's note and Cape's summary become a call page in the client's ${w.space}, placed through Fennec as a meeting's notes are. Never the transcript or the recording, which stay in Cape.`,
    reads: (w) =>
      `Every reader of that client's ${w.space} can read the call's notes, including people who cannot open the call in Cape, where only its managers, team leads and the agents on the call can. A call with no client in Fennec is never filed, and a call Cape deletes is taken out again.`,
    needs: { product: "Cape", linked: (e) => !!capePeer(e), words: "Vulpes is not paired with Cape yet, so it cannot read a call's notes. Whoever looks after the server pairs the two." },
    withdrawnBy: "cape.call.deleted",
  },
};

export const isMoment = (v: unknown): v is MomentId => typeof v === "string" && (MOMENT_IDS as readonly string[]).includes(v);

/** The moment that hears an event type, or null: Library acts on no other. */
export function momentFor(type: string): MomentId | null {
  return MOMENT_IDS.find((m) => MOMENTS[m].type === type) ?? null;
}

/** The `moments` part's options as stored: each moment on only where it was switched on (by an admin, or at a new organisation's first setup). */
export function momentOptions(raw: Record<string, unknown> | null | undefined): Record<MomentId, boolean> {
  return Object.fromEntries(MOMENT_IDS.map((m) => [m, raw?.[m] === true])) as Record<MomentId, boolean>;
}

/** The options a change may set: a moment's id and true or false, nothing else. */
export function checkMomentOptions(raw: Record<string, unknown>): Record<string, unknown> | string {
  const extra = Object.keys(raw).filter((k) => !isMoment(k));
  if (extra.length) return `Moments take ${MOMENT_IDS.join(", ")}, not ${extra.join(", ")}.`;
  for (const [k, v] of Object.entries(raw)) if (typeof v !== "boolean") return `${k} is true or false.`;
  return { ...raw };
}

/** Why switching a moment on lets more people read: a person's choice, made where these words are shown. */
export const MOMENT_WIDENS: Partial<Record<MomentId, string>> = {
  "corsac-signed": "puts each signed copy in front of every reader of the space it is filed in, including people who cannot open it in Corsac",
  // H12: a Delivery section names a won deal and the day it was won on a page every reader of the space reads.
  "fennec-stage":
    "starts a Delivery section on a client's overview page when a deal is won in Fennec, naming the deal and the day it was won, and puts the name and stage of the company's deal that moved on a page that named no deal, in front of every reader of that space, including people Fennec would not show the deal to",
  "cape-calls": "puts the notes of each phone call in front of every reader of the client's space it is filed in, including people who cannot open the call in Cape",
};

/** A moment that cannot act yet for a reason an admin can put right (no agent to act as): its words are kept when it parks. */
export class MomentWaits extends Error {}
