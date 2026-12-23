import type { SuitePresence } from "@codefox/shared/contracts/suite-graph.ts";
import type { Refused } from "@/lib/access/manage";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import type { DraftLeftOut, StudioDraftVia } from "@/lib/db/schema";
import type { TestimonialRow } from "@/lib/feedback/testimonials";
import { newId } from "@/lib/ids";
import { giveBack, takeCall } from "./caps";
import { agreedQuotes, notAgreedWords } from "./customer-words";
import type { NotAsked, UnknownOutcome } from "./drafter";
import { draftOfRequest, saveDraft, type DraftRow, type SavedDraft } from "./drafts";
import type { ReadMaterial } from "./material/types";
import { readStudioMaterial } from "./material/read";
import { getVoice, type Voice } from "./voice";

/**
 * One core for every studio draft, in this order:
 * 1. the same request id again answers the draft it made (never a second draft, nor a second bill);
 * 2. the customers' words it quotes are checked now, each one agreed;
 * 3. a draft of customers' words alone is made with no AI;
 * 4. AI ready, before anything is read from another product;
 * 5. a place under the person's cap, given back when refused before any model call;
 * 6. the material read now, as the person;
 * 7. the model's answer through the kind's guard, agreed words placed by code;
 * 8. saved for `made_for`.
 */

export interface CoreOptions {
  via: StudioDraftVia;
  routine?: { id: string; owner: User };
  presence?: SuitePresence;
  env?: Env;
  fetchImpl?: typeof fetch;
}

export interface CoreRead {
  owner: User;
  material: ReadMaterial[];
  leftOut: DraftLeftOut[];
  quotes: TestimonialRow[];
  voice: Voice | null;
  company: string;
  notAgreed: Array<{ text: string; who: string }>;
}

export interface CoreAsk {
  requestId: string | null;
  materialIds: string[];
  testimonialIds: string[];
  /** A draft that needs no model: what to save, or null to ask the model. */
  noAi?: (quotes: TestimonialRow[]) => SavedDraft | null;
  /** Its `NotAsked` gives the cap's place back. */
  draft: (read: CoreRead, call: { requestId: string; keepForRepeat: boolean }) => Promise<Refused | UnknownOutcome | NotAsked | SavedDraft>;
}

export async function draftCore(db: Db, by: User, ask: CoreAsk, opts: CoreOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const owner = opts.routine?.owner ?? by;
  if (ask.requestId) {
    const made = await draftOfRequest(db, owner.id, ask.requestId);
    if (made) return made;
  }
  const quotes = await agreedQuotes(db, ask.testimonialIds);
  if ("error" in quotes) return quotes;
  const skeleton = ask.noAi?.(quotes) ?? null;
  if (skeleton) return saveDraft(db, by, owner, skeleton, opts);
  // AI first: nothing is read from another product for a draft that cannot be made.
  const notReady = await aiNotReady("best", opts);
  if (notReady) return { error: AI_WORDS[notReady] };
  const taken = await takeCall(db, owner.id, "draft", ask.requestId);
  if ("error" in taken) return taken;
  const read = await readStudioMaterial(owner, ask.materialIds, opts);
  // Refused before any model call: the place under the cap is given back.
  if ("error" in read) return giveBack(db, taken).then(() => read);
  const [voice, company, notAgreed] = await Promise.all([getVoice(db), companyName(db), notAgreedWords(db)]);
  const drafted = await ask.draft(
    { owner, material: read.material, leftOut: read.leftOut, quotes, voice, company, notAgreed },
    { requestId: `growth.studio.draft:${owner.id}:${ask.requestId ?? newId("sdr")}`, keepForRepeat: ask.requestId !== null },
  );
  if ("notAsked" in drafted) return giveBack(db, taken).then(() => ({ error: drafted.error }));
  if ("error" in drafted) return drafted;
  return saveDraft(db, by, owner, drafted, opts);
}
