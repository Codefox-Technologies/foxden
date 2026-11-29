import { z } from "zod/v3";
import { voiceUrl } from "@/lib/driver/paths";
import type { DriverId } from "@/lib/driver/types";
import { SAY_LANGUAGES, type SayLanguage } from "@/lib/prompts/say-language";
import { VOICEMAIL_LENGTH_LIMITS } from "../tenant-limits";

/**
 * The voicemail document (`00` §2.4; `05` v3 profile V; 9N §4.3).
 *
 * One statically enumerated document shape, used both as a plan-time answer
 * (closed hours, nobody logged in) and as the target of the max-wait redirect
 * (`06` ES-11: a redirect only to an enumerated document). Its verbs, each with
 * a duration bound:
 *
 *  - `<Say>` — bounded by `prompt.boundSeconds`, derived from the text length;
 *  - `<Record>` — mono by construction [T26], bounded by `maxLength` plus the
 *    trailing-silence `timeout`; its `action` is REQUIRED, because without one
 *    Twilio re-requests the current document and would loop (`00` §2.1 notes);
 *  - `<Hangup/>` — reached when nothing was recorded (Twilio skips `action`
 *    and continues to the next verb).
 *
 * The recording-status callback names our segment, so the provider's
 * RecordingSid can be bound to it on the first callback (`bindVoicemailRecording`).
 * No bearer is minted into this document: nothing in it grants authority.
 */
/** The default longest message (0080); each plan is built with its tenant's own, `tenants.voicemail_max_seconds`. */
export const VOICEMAIL_MAX_LENGTH_SECONDS = VOICEMAIL_LENGTH_LIMITS.default;
/**
 * The trailing silence that ends a message. Not a setting: 5 s is both carriers' own default, a pause shorter than it
 * never cuts a caller off, and a longer one only adds dead air to the end of every voicemail someone listens to.
 */
export const VOICEMAIL_SILENCE_TIMEOUT_SECONDS = 5;
export const PROMPT_MAX_CHARS = 400;
export type VoicemailReason = "closed-hours" | "no-agents" | "timed-out" | "menu";

export const DEFAULT_MESSAGES: Record<VoicemailReason, string> = {
  "closed-hours": "Thank you for calling. We are closed right now. Please leave a message after the tone, and we will call you back.",
  "no-agents": "Thank you for calling. Nobody is available to take your call right now. Please leave a message after the tone, and we will call you back.",
  "timed-out": "Sorry to keep you waiting. Please leave a message after the tone, and we will call you back as soon as we can.",
  // 0013: a caller who chose the voicemail option of a menu.
  menu: "Please leave a message after the tone, and we will call you back.",
};

/** A spoken prompt's bound: ~10 characters a second of TTS, plus 2 s, capped at 60 s. */
export function sayBoundSeconds(text: string): number {
  return Math.min(60, Math.ceil(text.length / 10) + 2);
}

/**
 * 0078: a prompt that plays stored audio (an AI voice or an operator's recording) instead of the carrier reading its
 * words: the signed URL the carrier fetches (`lib/prompts/audio.ts`) and the audio's length, rounded up — its duration
 * contract, as the TTS estimate is for words. The words stay in the plan beside it: what was said, on the record.
 * Optional, so a plan committed before 0078 parses unchanged.
 */
export const promptAudioSchema = z.object({ url: z.string().url().regex(/^https?:\/\//), seconds: z.number().int().positive().max(60) }).strict();
export type PromptAudio = z.infer<typeof promptAudioSchema>;

/** A prompt's bound: the audio's own length when it plays audio, else the TTS estimate of its words. */
export function promptBoundSeconds(text: string, audio?: PromptAudio | null): number {
  return audio ? audio.seconds : sayBoundSeconds(text);
}

/** The language the carrier reads a prompt in (`lib/prompts/say-language.ts`). Optional: absent is the default voice,
 * as on every plan committed earlier and every South African tenant's. */
export const sayLanguageSchema = z.enum(SAY_LANGUAGES);

/** A plan's spoken prompt: words, its bound, the audio when there is some to play, and the language to read it in. */
export const promptSchema = z.object({ text: z.string().min(1).max(PROMPT_MAX_CHARS), boundSeconds: z.number().int().positive().max(60),
  audio: promptAudioSchema.optional(), language: sayLanguageSchema.optional() }).strict();

/** Build a plan's prompt from words, optional audio and the language of the tenant's home country (none: the default). */
export function planPrompt(text: string, audio?: PromptAudio | null, language?: SayLanguage): z.infer<typeof promptSchema> {
  const prompt = audio ? { text, boundSeconds: promptBoundSeconds(text, audio), audio } : { text, boundSeconds: sayBoundSeconds(text) };
  return language ? { ...prompt, language } : prompt;
}

const schema = z.object({
  version: z.literal(1), kind: z.literal("voicemail"), reason: z.enum(["closed-hours", "no-agents", "timed-out", "menu"]),
  planRevision: z.number().int().positive(),
  interactionId: z.string(), legId: z.string(), recordingId: z.string(), segmentId: z.string(),
  operationId: z.string(), commandId: z.string(),
  prompt: promptSchema,
  record: z.object({ maxLength: z.number().int().positive().max(VOICEMAIL_LENGTH_LIMITS.max), timeout: z.number().int().positive().max(30),
    action: z.string().url(), recordingStatusCallback: z.string().url() }).strict(),
  boundSeconds: z.number().int().positive(),
}).strict().superRefine((p, ctx) => {
  if (p.prompt.boundSeconds !== promptBoundSeconds(p.prompt.text, p.prompt.audio)) ctx.addIssue({ code: "custom", message: "prompt_bound_mismatch" });
  if (p.boundSeconds !== p.prompt.boundSeconds + p.record.maxLength + p.record.timeout) ctx.addIssue({ code: "custom", message: "voicemail_bound_mismatch" });
});
export type VoicemailDocumentPlan = z.infer<typeof schema>;

export interface VoicemailPlanInput {
  reason: VoicemailReason; interactionId: string; legId: string; recordingId: string; segmentId: string;
  operationId: string; commandId: string; planRevision: number; baseUrl: string; message: string | null;
  /** 0080: the tenant's longest message, in seconds; the default when not given (golden tests). */
  maxLengthSeconds?: number;
  /** 0078: the slot's stored audio, played instead of the carrier reading `message` (ignored without a message). */
  audio?: PromptAudio | null;
  /** The language of the tenant's home country (`sayLanguageFor`); absent reads in the default voice. */
  language?: SayLanguage;
  /** Whose callback paths the document names; the instance driver unless given (golden tests). */
  driver?: DriverId;
}
export function buildVoicemailPlan(input: VoicemailPlanInput): VoicemailDocumentPlan {
  const text = (input.message?.trim() || DEFAULT_MESSAGES[input.reason]).slice(0, PROMPT_MAX_CHARS);
  const prompt = planPrompt(text, input.message?.trim() ? input.audio : null, input.language);
  const record = { maxLength: input.maxLengthSeconds ?? VOICEMAIL_MAX_LENGTH_SECONDS, timeout: VOICEMAIL_SILENCE_TIMEOUT_SECONDS,
    action: voiceUrl(input.baseUrl, "voicemail-done", input.driver),
    recordingStatusCallback: `${voiceUrl(input.baseUrl, "recording-status", input.driver)}?segment=${encodeURIComponent(input.segmentId)}` };
  // OB-8: the engine renders it with the instance driver inside the same
  // decision, so an invalid character still fails before commit.
  return schema.parse({ version: 1, kind: "voicemail", reason: input.reason, planRevision: input.planRevision,
    interactionId: input.interactionId, legId: input.legId, recordingId: input.recordingId, segmentId: input.segmentId,
    operationId: input.operationId, commandId: input.commandId, prompt, record,
    boundSeconds: prompt.boundSeconds + record.maxLength + record.timeout });
}

export function parseVoicemailPlan(value: unknown): VoicemailDocumentPlan {
  return schema.parse(value);
}
