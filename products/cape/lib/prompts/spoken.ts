import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { numberPrompts, promptAudio, prompts } from "@/lib/db/schema/prompts";
import { env } from "@/lib/config/env";
import type { PromptAudio } from "@/lib/engine/plan/voicemail";
import { audioOnDisk, promptAudioUrl } from "./files";
import type { PromptSlot } from "./slots";

/**
 * What a caller hears in one slot of a number, decided by the engine when it commits a plan (0078):
 *
 *  1. the prompt linked to that slot (`number_prompts`): its words, and — when its source is `ai` or `upload` and that
 *     audio is stored and its file is on disk — the signed URL the carrier plays;
 *  2. else the number's old text for that slot (`fallback`: `closed_message`, the menu's `prompt`, …);
 *  3. else nothing, and the plan uses the product's default wording.
 *
 * **Never silent.** Audio is only ever named alongside words, and only when its file is there at commit time; a
 * prompt whose AI audio failed, whose upload is missing, or whose file has gone is read by the carrier instead. Files
 * are content-addressed and never rewritten (`./audio.ts`), so what a committed plan names stays playable.
 */
export interface Spoken { text: string; audio?: PromptAudio }

export async function spokenFor(q: DbOrTx, numberId: string | null, slot: PromptSlot, fallback: string | null | undefined, baseUrl: string,
  opts: { storageDir?: string; secret?: string } = {}): Promise<Spoken | null> {
  const fallbackText = fallback?.trim() ? fallback : null;
  if (!numberId) return fallbackText ? { text: fallbackText } : null;
  const [linked] = await q.select({ text: prompts.text, source: prompts.source, aiAudioId: prompts.aiAudioId, uploadAudioId: prompts.uploadAudioId })
    .from(numberPrompts).innerJoin(prompts, eq(prompts.id, numberPrompts.promptId))
    .where(and(eq(numberPrompts.numberId, numberId), eq(numberPrompts.slot, slot)));
  if (!linked) return fallbackText ? { text: fallbackText } : null;
  const audioId = linked.source === "ai" ? linked.aiAudioId : linked.source === "upload" ? linked.uploadAudioId : null;
  if (!audioId) return { text: linked.text };
  const [audio] = await q.select({ id: promptAudio.id, storageKey: promptAudio.storageKey, durationMs: promptAudio.durationMs })
    .from(promptAudio).where(eq(promptAudio.id, audioId));
  const e = env();
  if (!audio || !(await audioOnDisk(opts.storageDir ?? e.STORAGE_DIR, audio.storageKey))) return { text: linked.text };
  return { text: linked.text, audio: { url: promptAudioUrl(baseUrl, opts.secret ?? e.APP_SECRET, audio.id),
    seconds: Math.min(60, Math.max(1, Math.ceil(audio.durationMs / 1000))) } };
}
