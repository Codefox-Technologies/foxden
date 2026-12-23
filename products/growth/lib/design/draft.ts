import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { figure } from "@/lib/audience/words";
import { giveBack, takeCall } from "@/lib/studio/caps";
import { blocksWith } from "@/lib/studio/drafter";
import { buildDraftPayload, TONE_WORDS } from "@/lib/studio/prompt";
import { getVoice } from "@/lib/studio/voice";
import type { EmailDocument } from "./document";
import { HEAD } from "@/lib/brand/head";

/**
 * Nothing is saved here. The model's answer is read twice, against its own strict shape and against the email schema,
 * so nothing it says reaches the canvas unread. A missing fact becomes a [bracketed] placeholder, and a button keeps
 * a link only when the notes hold it. Each one counts against the person's drafts cap.
 */

export const DRAFT_LIMITS = { notes: 8000, blocks: 24, words: 2000, answer: 16_000 } as const;
export const TONES = {
  friendly: { label: "Friendly", words: TONE_WORDS.friendly },
  plain: { label: "Plain", words: TONE_WORDS.plain },
  formal: { label: "Formal", words: TONE_WORDS.formal },
} as const;
export type Tone = keyof typeof TONES;

export interface DraftResult {
  document: EmailDocument;
  notes: string[];
}

export async function draftEmail(db: DbOrTx, by: User, input: { notes?: unknown; tone?: unknown }, opts: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<Refused | DraftResult> {
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  if (!notes) return { error: "Write or paste what the email should say: notes, an outline or a rough draft." };
  if (notes.length > DRAFT_LIMITS.notes) return { error: `Keep the notes under ${figure(DRAFT_LIMITS.notes)} characters.` };
  const tone = typeof input.tone === "string" && input.tone in TONES ? (input.tone as Tone) : undefined;
  if (input.tone !== undefined && input.tone !== tone) return { error: `Choose a tone ${HEAD.name} knows: ${Object.keys(TONES).join(", ")}.` };
  const voice = await getVoice(db);
  const payload = buildDraftPayload({ shape: "blocks", company: await companyName(db), today: new Date(), brief: notes, voice, tone });
  const taken = await takeCall(getDb(), by.id, "draft", null);
  if ("error" in taken) return taken;
  const drafted = await blocksWith(payload as typeof payload & { shape: "blocks" }, by, opts);
  // Refused before any model call, so the place under the cap is given back.
  if ("notAsked" in drafted) return giveBack(getDb(), taken).then(() => ({ error: drafted.error }));
  return drafted;
}
