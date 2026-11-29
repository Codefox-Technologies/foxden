import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { promptAudio } from "@/lib/db/schema/prompts";
import { newId } from "@/lib/ids";
import { writeFileDurably } from "@/lib/recording/durable";
import { mp3Layer, readRecording } from "@/lib/recording/mp3";
import { ACCEPTED_SAMPLE_RATES, energyReport, parseWav } from "@/lib/recording/wav";
import { synthesize, type TtsAdapter } from "@/lib/ai/tts";
import type { TtsVoice } from "@/lib/ai/tts/voices";
import { UPLOAD_MAX_BYTES, UPLOAD_MAX_MS } from "./slots";
import { audioFile, audioOnDisk } from "./files";

/**
 * A prompt's audio (0078): stored under `STORAGE_DIR/prompts/<sha256>.<wav|mp3>`, content-addressed — the same bytes
 * are one file, and a file is never rewritten, so a plan committed with a URL keeps playing what it named even after
 * the prompt changes. A row in `prompt_audio` is written only once its file is durably on disk (`writeFileDurably`).
 *
 * Old files are kept. They are small (a minute of 16 kHz audio is under 2 MB), and a committed call plan may still
 * name one; sweeping files no prompt and no live plan refers to is follow-up work, not a correctness need.
 */
export type PromptAudioRow = typeof promptAudio.$inferSelect;

const PROMPTS_DIR = "prompts";

function storageKeyFor(sha256: string, contentType: "audio/wav" | "audio/mpeg"): string {
  return `${PROMPTS_DIR}/${sha256}.${contentType === "audio/mpeg" ? "mp3" : "wav"}`;
}

/** The bytes on disk under their own hash (a no-op when that file is already there). */
async function writeAudio(storageDir: string, bytes: Buffer, contentType: "audio/wav" | "audio/mpeg"): Promise<{ sha256: string; storageKey: string }> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = storageKeyFor(sha256, contentType);
  const file = audioFile(storageDir, storageKey)!;
  if (!(await audioOnDisk(storageDir, storageKey))) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFileDurably(file, bytes);
  }
  return { sha256, storageKey };
}

async function store(q: DbOrTx, storageDir: string, row: { tenantId: string; kind: "ai" | "upload"; cacheKey?: string; model?: string; voice?: string;
  bytes: Buffer; contentType: "audio/wav" | "audio/mpeg"; durationMs: number }): Promise<PromptAudioRow> {
  const { sha256, storageKey } = await writeAudio(storageDir, row.bytes, row.contentType);
  const [inserted] = await q.insert(promptAudio).values({ id: newId("pau"), tenantId: row.tenantId, kind: row.kind, cacheKey: row.cacheKey ?? null,
    model: row.model ?? null, voice: row.voice ?? null, sha256, storageKey, contentType: row.contentType, bytes: row.bytes.length,
    durationMs: Math.max(1, row.durationMs) }).onConflictDoNothing().returning();
  if (inserted) return inserted;
  // Two saves raced to the same AI words and voice: the other one's row is the same audio.
  const [existing] = await q.select().from(promptAudio).where(and(eq(promptAudio.tenantId, row.tenantId), eq(promptAudio.cacheKey, row.cacheKey!)));
  return existing;
}

/**
 * The cache key of the words in a voice by a model: the same words in the same voice are generated once per tenant,
 * and again when Codefox Admin routes Cape's speech to another model. `model` is the one Admin's status names.
 */
export function aiCacheKey(text: string, voice: string, model: string): string {
  return createHash("sha256").update(`cape/prompt-tts/v1\0${model}\0${voice}\0${text.replace(/\s+/g, " ").trim()}`).digest("hex");
}

/**
 * The tenant's AI audio for these words in this voice, made now unless it already exists. Throws `TtsError`. `routed`
 * is the model Codefox Admin's status says Cape's speech goes to (the cache key's); the row records the model Admin's
 * answer says spoke. `externalUserId` is the Cape user who asked for it, for the gateway's attribution; absent when
 * nobody did.
 */
export async function aiAudio(q: DbOrTx, storageDir: string, adapter: TtsAdapter, tenantId: string, text: string, voice: TtsVoice,
  routed: string, externalUserId?: string): Promise<PromptAudioRow> {
  const cacheKey = aiCacheKey(text, voice, routed);
  const [hit] = await q.select().from(promptAudio).where(and(eq(promptAudio.tenantId, tenantId), eq(promptAudio.cacheKey, cacheKey)));
  if (hit && await audioOnDisk(storageDir, hit.storageKey)) return hit;
  const { wav, model } = await synthesize(adapter, text, voice, externalUserId);
  const info = parseWav(wav);
  if (info.durationMs > UPLOAD_MAX_MS) throw new AudioRefused("audio_too_long");
  if (hit) {
    // The row outlived its file (a restore without STORAGE_DIR, say): the same words again, under the new bytes' name.
    const { sha256, storageKey } = await writeAudio(storageDir, wav, "audio/wav");
    const [updated] = await q.update(promptAudio).set({ sha256, storageKey, model, bytes: wav.length, durationMs: Math.max(1, info.durationMs) })
      .where(eq(promptAudio.id, hit.id)).returning();
    return updated;
  }
  return store(q, storageDir, { tenantId, kind: "ai", cacheKey, model, voice, bytes: wav, contentType: "audio/wav", durationMs: info.durationMs });
}

/** An upload refused, with the code the admin route answers and the editor shows. */
export class AudioRefused extends Error {
  constructor(readonly code: "audio_too_large" | "audio_too_long" | "audio_empty" | "audio_not_wav_or_mp3" | "audio_format_unsupported" | "audio_unreadable") { super(code); }
}

/**
 * An operator's recording, read by its bytes — never its name or declared type — at most 5 MB and 60 s, and only what
 * both carriers' `<Play>` takes reliably: a 16-bit PCM mono WAV at 8 or 16 kHz, or an MP3 (MPEG Layer III). Anything else
 * is `audio_format_unsupported`. MP3 is decoded once here to learn its length (the same decoder the recording import
 * uses); nothing is transcoded, so the carrier plays exactly what was uploaded.
 */
export async function checkUpload(bytes: Buffer): Promise<{ contentType: "audio/wav" | "audio/mpeg"; durationMs: number }> {
  if (!bytes.length) throw new AudioRefused("audio_empty");
  if (bytes.length > UPLOAD_MAX_BYTES) throw new AudioRefused("audio_too_large");
  const riff = bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE";
  // MPEG Layer I or II is refused before it is decoded: the decoder reads it, a carrier may not.
  const layer = mp3Layer(bytes);
  if (layer !== null && layer !== 3) throw new AudioRefused("audio_format_unsupported");
  let read: Awaited<ReturnType<typeof readRecording>>;
  try { read = await readRecording(bytes); }
  catch (error) {
    // A WAV that is not PCM (float, µ-law, ADPCM …) is a format both carriers may refuse, not a damaged file.
    throw new AudioRefused(riff && error instanceof Error && error.message === "wav_not_pcm" ? "audio_format_unsupported" : riff ? "audio_unreadable" : "audio_not_wav_or_mp3");
  }
  if (read.format === "wav" && !riff) throw new AudioRefused("audio_not_wav_or_mp3");
  // What both carriers' <Play> takes reliably from a WAV: 16-bit PCM, mono, 8 or 16 kHz.
  if (read.format === "wav" && (read.info.channels !== 1 || read.info.bitsPerSample !== 16 || !ACCEPTED_SAMPLE_RATES.includes(read.info.sampleRate)))
    throw new AudioRefused("audio_format_unsupported");
  if (read.info.frames === 0 || read.info.durationMs < 1) throw new AudioRefused("audio_empty");
  // A file of silence would play callers nothing: refused as having no audio, at the recording import's silence floor.
  if (energyReport(read.pcm, read.info).rms.every(r => r < 1e-4)) throw new AudioRefused("audio_empty");
  if (read.info.durationMs > UPLOAD_MAX_MS) throw new AudioRefused("audio_too_long");
  return { contentType: read.format === "mp3" ? "audio/mpeg" : "audio/wav", durationMs: read.info.durationMs };
}

export async function uploadAudio(q: DbOrTx, storageDir: string, tenantId: string, bytes: Buffer): Promise<PromptAudioRow> {
  const { contentType, durationMs } = await checkUpload(bytes);
  return store(q, storageDir, { tenantId, kind: "upload", bytes, contentType, durationMs });
}

