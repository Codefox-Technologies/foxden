import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type DbOrTx } from "@/lib/db/client";
import { numberPrompts, promptAudio, prompts, PROMPT_SOURCES, type PromptSource } from "@/lib/db/schema/prompts";
import { env, type Env } from "@/lib/config/env";
import { newId } from "@/lib/ids";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { forgetVoiceAvailability, ttsAdapter, TtsError, voiceAvailability } from "@/lib/ai/tts";
import type { SpeakVoice, TtsVoice, VoiceAvailability } from "@/lib/ai/tts/voices";
import { aiAudio, AudioRefused, uploadAudio } from "./audio";
import { promptAudioUrl } from "./files";
import { PROMPT_TEXT_MAX } from "./slots";

/**
 * The tenant's caller-prompt library (0078), as Settings → Numbers edits it inline. A prompt keeps its words always;
 * its source says what callers hear. AI audio is made when a prompt is saved with source `ai` and its words or voice
 * changed (or it has none yet) — once, cached by words and voice (`./audio.ts`) — never per phone call. A generation
 * that fails still saves the prompt, with `ai_error` set: callers hear the carrier read the words until it succeeds.
 *
 * Every change writes its access-log row in the same transaction. The app and the engine share STORAGE_DIR.
 */
export interface AdminPrompt {
  id: string; name: string; text: string; source: PromptSource; voice: TtsVoice | null;
  /** What a caller hears right now: the source when its audio is there, else the carrier reading the words. */
  hears: PromptSource;
  ai: { ready: boolean; error: string | null; previewUrl: string | null };
  upload: { ready: boolean; previewUrl: string | null; durationMs: number | null };
  /** How many number slots play this prompt. */
  usedBy: number;
  updatedAt: string;
}

/** `voices` are those of the model Codefox Admin routes Cape's speech to, empty while AI voice is unavailable. */
export interface PromptLibrary { prompts: AdminPrompt[]; voice: VoiceAvailability; voices: SpeakVoice[] }

type Actor = { userId: string; meta: RequestMeta };
type PromptRow = typeof prompts.$inferSelect;
type AudioDeps = { env?: Pick<Env, "STORAGE_DIR" | "APP_SECRET" | "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">;
  fetchImpl?: typeof fetch };

/** A preview is played by the operator's browser, on this origin: the same signed path as the carrier's, relative. */
const previewUrl = (secret: string, audioId: string | null) => audioId ? promptAudioUrl("", secret, audioId) : null;

async function shape(q: DbOrTx, rows: PromptRow[], secret: string): Promise<AdminPrompt[]> {
  if (!rows.length) return [];
  const audioIds = rows.flatMap(r => [r.aiAudioId, r.uploadAudioId]).filter((id): id is string => !!id);
  const audio = audioIds.length ? await q.select({ id: promptAudio.id, durationMs: promptAudio.durationMs }).from(promptAudio).where(inArray(promptAudio.id, audioIds)) : [];
  const duration = new Map(audio.map(a => [a.id, a.durationMs]));
  const uses = await q.select({ promptId: numberPrompts.promptId, n: sql<number>`count(*)::int` }).from(numberPrompts)
    .where(inArray(numberPrompts.promptId, rows.map(r => r.id))).groupBy(numberPrompts.promptId);
  const used = new Map(uses.map(u => [u.promptId, u.n]));
  return rows.map(r => {
    const aiReady = !!r.aiAudioId && !r.aiError, uploadReady = !!r.uploadAudioId;
    const hears: PromptSource = r.source === "ai" && aiReady ? "ai" : r.source === "upload" && uploadReady ? "upload" : "carrier";
    return { id: r.id, name: r.name, text: r.text, source: r.source, voice: r.voice ?? null, hears,
      ai: { ready: aiReady, error: r.aiError, previewUrl: aiReady ? previewUrl(secret, r.aiAudioId) : null },
      upload: { ready: uploadReady, previewUrl: previewUrl(secret, r.uploadAudioId), durationMs: r.uploadAudioId ? duration.get(r.uploadAudioId) ?? null : null },
      usedBy: used.get(r.id) ?? 0, updatedAt: r.updatedAt.toISOString() };
  });
}

export async function listPrompts(tenantId: string, deps: AudioDeps = {}): Promise<PromptLibrary> {
  const e = deps.env ?? env();
  const rows = await db.select().from(prompts).where(eq(prompts.tenantId, tenantId)).orderBy(asc(prompts.name), asc(prompts.id));
  const voice = await voiceAvailability(e, { fetchImpl: deps.fetchImpl });
  return { prompts: await shape(db, rows, e.APP_SECRET), voice, voices: voice.available ? voice.voices : [] };
}

const text = z.string().trim().min(1).max(PROMPT_TEXT_MAX);
/** A voice id as Codefox Admin names it; whether Admin offers it is checked when the audio is made (`generate`). */
const voiceId = z.string().trim().min(1).max(40);
export const promptCreate = z.object({
  name: z.string().trim().min(1).max(80),
  text,
  /** Absent is `carrier`. */
  source: z.enum(PROMPT_SOURCES).optional(),
  voice: voiceId.nullable().optional(),
}).strict();
export const promptPatch = promptCreate.partial().strict();

/** `voice_unavailable`: an `ai` prompt with no voice while AI voice is unavailable; `code` says why (`VoiceUnavailableReason`). */
export type PromptResult = { status: "ok"; prompt: AdminPrompt } | { status: "not_found" } | { status: "invalid"; code: string }
  | { status: "voice_unavailable"; code: string };

/**
 * The AI audio a prompt should now point at, or the reason it has none, and the voice it is in. Only called when the
 * prompt's source is `ai` and its words or voice changed (or it has no audio yet). Network work, outside any
 * transaction. No voice yet is Admin's first voice for the model it routes Cape's speech to; a voice Admin no longer
 * offers is `voice_unavailable`. `userId` is the admin who saved or previewed it: through the gateway, Admin meters the
 * speech on their org instead of `unresolved`.
 */
async function generate(tenantId: string, words: string, voice: TtsVoice | null, deps: AudioDeps,
  userId?: string): Promise<{ audioId: string | null; error: string | null; voice: TtsVoice | null }> {
  const e = deps.env ?? env();
  const availability = await voiceAvailability(e, { fetchImpl: deps.fetchImpl });
  if (!availability.available) return { audioId: null, error: availability.reason, voice };
  const chosen = voice ?? availability.voices[0]!.id;
  if (!availability.voices.some(v => v.id === chosen)) return { audioId: null, error: "voice_unavailable", voice: chosen };
  const adapter = ttsAdapter(e, { fetchImpl: deps.fetchImpl });
  if (!adapter) return { audioId: null, error: "ai_not_connected", voice: chosen };
  try {
    const audio = await aiAudio(db, e.STORAGE_DIR, adapter, tenantId, words, chosen, availability.model, userId);
    return { audioId: audio.id, error: null, voice: chosen };
  } catch (error) {
    if (error instanceof TtsError) { forgetVoiceAvailability(); return { audioId: null, error: error.code, voice: chosen }; }
    if (error instanceof AudioRefused) return { audioId: null, error: error.code, voice: chosen };
    console.error("cape prompts: AI voice generation failed", error instanceof Error ? error.name : "error");
    return { audioId: null, error: "failed", voice: chosen };
  }
}

export async function createPrompt(actor: Actor, tenantId: string, input: z.infer<typeof promptCreate>, deps: AudioDeps = {}): Promise<PromptResult> {
  if (input.source === "upload") return { status: "invalid", code: "upload_needs_a_recording" };
  const ai = input.source === "ai" ? await generate(tenantId, input.text, input.voice ?? null, deps, actor.userId) : null;
  const voice = ai?.voice ?? input.voice ?? null;
  // An `ai` prompt keeps its voice (`prompts_ai_has_voice`). None named is Admin's first; while AI voice is unavailable
  // there is none to take, so it is refused with why, before anything is written.
  if (ai && !voice) return { status: "voice_unavailable", code: ai.error ?? "failed" };
  const id = newId("prm");
  const row = await db.transaction(async tx => {
    const [inserted] = await tx.insert(prompts).values({ id, tenantId, name: input.name, text: input.text, source: input.source ?? "carrier", voice,
      aiAudioId: ai?.audioId ?? null, aiError: ai?.error ?? null }).returning();
    await logAccess(tx, { userId: actor.userId, action: "admin.prompt.create", subject: `prompt:${id}`, meta: actor.meta,
      detail: { source: input.source ?? "carrier", ...(voice ? { voice } : {}), ...(ai?.error ? { aiError: ai.error } : {}) } });
    return inserted;
  });
  return { status: "ok", prompt: (await shape(db, [row], (deps.env ?? env()).APP_SECRET))[0] };
}

export async function updatePrompt(actor: Actor, tenantId: string, id: string, patch: z.infer<typeof promptPatch>, deps: AudioDeps = {}): Promise<PromptResult> {
  const [current] = await db.select().from(prompts).where(and(eq(prompts.id, id), eq(prompts.tenantId, tenantId)));
  if (!current) return { status: "not_found" };
  const source = patch.source ?? current.source;
  const words = patch.text ?? current.text;
  const voice = patch.voice === undefined ? current.voice : patch.voice;
  if (source === "upload" && !current.uploadAudioId) return { status: "invalid", code: "upload_needs_a_recording" };
  // Make AI audio when the prompt plays AI and what it would say changed, or it has none (or its last try failed).
  const wordsChanged = words.replace(/\s+/g, " ").trim() !== current.text.replace(/\s+/g, " ").trim();
  const needsAudio = source === "ai" && (wordsChanged || voice !== current.voice || !current.aiAudioId || !!current.aiError);
  const ai = needsAudio ? await generate(tenantId, words, voice, deps, actor.userId) : null;
  const aiVoice = ai?.voice ?? voice;
  if (source === "ai" && !aiVoice) return { status: "voice_unavailable", code: ai?.error ?? "failed" };
  const row = await db.transaction(async tx => {
    const [updated] = await tx.update(prompts).set({
      name: patch.name ?? current.name, text: words, source, voice: aiVoice,
      // New words or voice make the old AI audio wrong: it is kept only while it still says the same thing.
      ...(ai ? { aiAudioId: ai.audioId, aiError: ai.error } : wordsChanged || aiVoice !== current.voice ? { aiAudioId: null, aiError: null } : {}),
      updatedAt: sql`now()`,
    }).where(and(eq(prompts.id, id), eq(prompts.tenantId, tenantId))).returning();
    await logAccess(tx, { userId: actor.userId, action: "admin.prompt.update", subject: `prompt:${id}`, meta: actor.meta,
      detail: { fields: Object.keys(patch), source, ...(ai?.error ? { aiError: ai.error } : {}) } });
    return updated;
  });
  return { status: "ok", prompt: (await shape(db, [row], (deps.env ?? env()).APP_SECRET))[0] };
}

export type UploadResult = PromptResult | { status: "refused"; code: AudioRefused["code"] };

/** An operator's recording for a prompt: checked by its bytes, stored, and made the prompt's source. */
export async function attachUpload(actor: Actor, tenantId: string, id: string, bytes: Buffer, deps: AudioDeps = {}): Promise<UploadResult> {
  const e = deps.env ?? env();
  const [current] = await db.select().from(prompts).where(and(eq(prompts.id, id), eq(prompts.tenantId, tenantId)));
  if (!current) return { status: "not_found" };
  let audio;
  try { audio = await uploadAudio(db, e.STORAGE_DIR, tenantId, bytes); }
  catch (error) { if (error instanceof AudioRefused) return { status: "refused", code: error.code }; throw error; }
  const row = await db.transaction(async tx => {
    const [updated] = await tx.update(prompts).set({ uploadAudioId: audio.id, source: "upload", updatedAt: sql`now()` })
      .where(and(eq(prompts.id, id), eq(prompts.tenantId, tenantId))).returning();
    await logAccess(tx, { userId: actor.userId, action: "admin.prompt.upload", subject: `prompt:${id}`, meta: actor.meta,
      detail: { bytes: audio.bytes, durationMs: audio.durationMs, contentType: audio.contentType } });
    return updated;
  });
  return { status: "ok", prompt: (await shape(db, [row], e.APP_SECRET))[0] };
}

/** Remove a prompt no number plays. One that is in use is refused: unlink it from its numbers first. */
export async function deletePrompt(actor: Actor, tenantId: string, id: string): Promise<{ status: "ok" | "not_found" | "in_use" }> {
  return db.transaction(async tx => {
    const [current] = await tx.select().from(prompts).where(and(eq(prompts.id, id), eq(prompts.tenantId, tenantId))).for("update");
    if (!current) return { status: "not_found" } as const;
    const [use] = await tx.select({ n: sql<number>`count(*)::int` }).from(numberPrompts).where(eq(numberPrompts.promptId, id));
    if (use.n > 0) return { status: "in_use" } as const;
    await tx.delete(prompts).where(eq(prompts.id, id));
    await logAccess(tx, { userId: actor.userId, action: "admin.prompt.delete", subject: `prompt:${id}`, meta: actor.meta });
    return { status: "ok" } as const;
  });
}

export const previewRequest = z.object({ text, voice: voiceId }).strict();
export type PreviewResult = { status: "ok"; previewUrl: string } | { status: "unavailable"; code: string };

/**
 * The words in a voice, for the operator to hear before saving. Made once and cached like a saved prompt's audio, so
 * saving the same words in the same voice afterwards costs nothing more.
 */
export async function previewPrompt(actor: Actor, tenantId: string, input: z.infer<typeof previewRequest>, deps: AudioDeps = {}): Promise<PreviewResult> {
  const result = await generate(tenantId, input.text, input.voice, deps, actor.userId);
  await logAccess(db, { userId: actor.userId, action: "admin.prompt.preview", subject: `tenant:${tenantId}`, meta: actor.meta,
    detail: { voice: input.voice, characters: input.text.length, ...(result.error ? { error: result.error } : {}) } });
  if (!result.audioId) return { status: "unavailable", code: result.error ?? "failed" };
  return { status: "ok", previewUrl: previewUrl((deps.env ?? env()).APP_SECRET, result.audioId)! };
}

/** Each number's slot → prompt id, for the numbers given. */
export async function slotsOf(q: DbOrTx, numberIds: string[]): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (!numberIds.length) return out;
  const rows = await q.select().from(numberPrompts).where(inArray(numberPrompts.numberId, numberIds));
  for (const r of rows) out.set(r.numberId, { ...(out.get(r.numberId) ?? {}), [r.slot]: r.promptId });
  return out;
}
