import { z } from "zod/v3";
import { voiceUrl } from "@/lib/driver/paths";
import type { DriverId } from "@/lib/driver/types";
import { SAY_LANGUAGES, type SayLanguage } from "@/lib/prompts/say-language";
import { VOICEMAIL_LENGTH_LIMITS } from "../tenant-limits";

/**
 * A plan-time answer, and the target of the max-wait redirect. `<Record>`'s `action` is REQUIRED: without one Twilio
 * re-requests the current document and would loop. `<Hangup/>` is reached when nothing was recorded, as Twilio then
 * skips `action`. Nothing in the document grants authority.
 */
const VOICEMAIL_MAX_LENGTH_SECONDS = VOICEMAIL_LENGTH_LIMITS.default;
/**
 * The trailing silence that ends a message: both carriers' own default. Shorter cuts callers off; longer only adds
 * dead air.
 */
const VOICEMAIL_SILENCE_TIMEOUT_SECONDS = 5;
export const PROMPT_MAX_CHARS = 400;
export type VoicemailReason = "closed-hours" | "no-agents" | "timed-out" | "menu";

const DEFAULT_MESSAGES: Record<VoicemailReason, string> = {
  "closed-hours": "Thank you for calling. We are closed right now. Please leave a message after the tone, and we will call you back.",
  "no-agents": "Thank you for calling. Nobody is available to take your call right now. Please leave a message after the tone, and we will call you back.",
  "timed-out": "Sorry to keep you waiting. Please leave a message after the tone, and we will call you back as soon as we can.",
  menu: "Please leave a message after the tone, and we will call you back.",
};

export function sayBoundSeconds(text: string): number {
  return Math.min(60, Math.ceil(text.length / 10) + 2);
}

/**
 * Stored audio played instead of the carrier reading the words, with its length rounded up. The words stay in the
 * plan beside it: what was said, on the record. Optional, so an older plan parses unchanged.
 */
export const promptAudioSchema = z.object({ url: z.string().url().regex(/^https?:\/\//), seconds: z.number().int().positive().max(60) }).strict();
export type PromptAudio = z.infer<typeof promptAudioSchema>;

export function promptBoundSeconds(text: string, audio?: PromptAudio | null): number {
  return audio ? audio.seconds : sayBoundSeconds(text);
}

/** Optional: absent is the default voice, as on older plans and every South African tenant's. */
export const sayLanguageSchema = z.enum(SAY_LANGUAGES);

export const promptSchema = z.object({ text: z.string().min(1).max(PROMPT_MAX_CHARS), boundSeconds: z.number().int().positive().max(60),
  audio: promptAudioSchema.optional(), language: sayLanguageSchema.optional() }).strict();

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
  audio?: PromptAudio | null;
  language?: SayLanguage;
  driver?: DriverId;
}
export function buildVoicemailPlan(input: VoicemailPlanInput): VoicemailDocumentPlan {
  const text = (input.message?.trim() || DEFAULT_MESSAGES[input.reason]).slice(0, PROMPT_MAX_CHARS);
  const prompt = planPrompt(text, input.message?.trim() ? input.audio : null, input.language);
  const record = { maxLength: input.maxLengthSeconds ?? VOICEMAIL_MAX_LENGTH_SECONDS, timeout: VOICEMAIL_SILENCE_TIMEOUT_SECONDS,
    action: voiceUrl(input.baseUrl, "voicemail-done", input.driver),
    recordingStatusCallback: `${voiceUrl(input.baseUrl, "recording-status", input.driver)}?segment=${encodeURIComponent(input.segmentId)}` };
  // The engine renders it with the instance driver inside the same decision, so an invalid character still fails before
  // commit.
  return schema.parse({ version: 1, kind: "voicemail", reason: input.reason, planRevision: input.planRevision,
    interactionId: input.interactionId, legId: input.legId, recordingId: input.recordingId, segmentId: input.segmentId,
    operationId: input.operationId, commandId: input.commandId, prompt, record,
    boundSeconds: prompt.boundSeconds + record.maxLength + record.timeout });
}

export function parseVoicemailPlan(value: unknown): VoicemailDocumentPlan {
  return schema.parse(value);
}
