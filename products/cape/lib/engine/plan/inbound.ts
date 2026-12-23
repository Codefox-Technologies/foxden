import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod/v3";
import { DEFAULT_MAX_LEG_SECONDS, conferenceMember } from "@/lib/driver/conference";
import { voiceUrl } from "@/lib/driver/paths";
import type { DriverId } from "@/lib/driver/types";
import type { SayLanguage } from "@/lib/prompts/say-language";
import { PROMPT_MAX_CHARS, promptAudioSchema, promptBoundSeconds, sayLanguageSchema } from "./voicemail";

// The provider allows 500 ms end-to-end (250 ms in the handler). This covers commit confirmation and handoff;
// exceeding it REFUSES dispatch.
export const RESPONSE_ALLOWANCE_MS = 2_000;
export const JOIN_ALLOWANCE_MS = 60_000;
export const ACTION_DELIVERY_ALLOWANCE_SECONDS = 300;

const pause = z.object({ kind: z.literal("pause"), seconds: z.number().int().positive().max(60) }).strict();
/** Bounded like every pre-join verb: its TTS bound is its duration contract. */
// With `audio` the driver plays it instead of reading `text`; its bound is then the audio's length. `language`: what
// the carrier reads it in (the tenant's home country); absent, the default voice, as on older plans.
const say = z.object({ kind: z.literal("say"), text: z.string().min(1).max(PROMPT_MAX_CHARS), seconds: z.number().int().positive().max(60),
  audio: promptAudioSchema.optional(), language: sayLanguageSchema.optional() }).strict()
  .refine(v => v.seconds === promptBoundSeconds(v.text, v.audio), "say_bound_mismatch");
const prejoinVerb = z.union([pause, say]);
export const conferenceMemberSchema = z.object({ label: z.string(), startOnEnter: z.boolean(), endOnExit: z.boolean(), muted: z.boolean(),
  callbackBase: z.string().url(), region: z.string().min(1).optional() }).strict();
const schema = z.object({
  version: z.literal(2), planRevision: z.number().int().positive(),
  interactionId: z.string(), mediaSessionId: z.string(), legId: z.string(), admissionId: z.string(),
  operationId: z.string(), commandId: z.string(), routingGeneration: z.number().int().positive(),
  prejoin: z.array(prejoinVerb), prejoinBoundSeconds: z.number().int().nonnegative(),
  dial: z.object({ timeLimit: z.number().int().positive().max(DEFAULT_MAX_LEG_SECONDS),
    action: z.string().url(), conference: conferenceMemberSchema,
    /** Absent: the provider's hold music, as on older plans. */
    waitAudio: z.literal("ringback").optional() }).strict(),
}).strict().superRefine((p, ctx) => {
  if (p.prejoinBoundSeconds !== p.prejoin.reduce((total, verb) => total + verb.seconds, 0)) ctx.addIssue({ code: "custom", message: "prejoin_bound_mismatch" });
});
export type InboundDocumentPlan = z.infer<typeof schema>;
export interface PlanInput {
  interactionId: string; mediaSessionId: string; legId: string; admissionId: string;
  operationId: string; commandId: string; routingGeneration: number; planRevision: number;
  baseUrl: string; region?: string | null; maxLegSeconds: number; actionToken: string;
  prejoin?: unknown[];
  waitAudio?: "ringback";
  language?: SayLanguage;
  driver?: DriverId;
}
export function buildInboundPlan(input: PlanInput): InboundDocumentPlan {
  // There is no generic XML/string escape hatch for an unbounded prefix. New verb kinds need a duration contract before
  // they can join this union.
  const prejoin = z.array(prejoinVerb).parse(input.prejoin ?? [])
    .map(verb => verb.kind === "say" && input.language ? { ...verb, language: input.language } : verb);
  return schema.parse({ version: 2, planRevision: input.planRevision,
    interactionId: input.interactionId, mediaSessionId: input.mediaSessionId, legId: input.legId,
    admissionId: input.admissionId, operationId: input.operationId, commandId: input.commandId,
    routingGeneration: input.routingGeneration, prejoin,
    prejoinBoundSeconds: prejoin.reduce((total, verb) => total + verb.seconds, 0),
    dial: { timeLimit: input.maxLegSeconds,
      action: `${voiceUrl(input.baseUrl, "dial-action", input.driver)}?t=${encodeURIComponent(input.actionToken)}`,
      conference: conferenceMember({ role: "customer", preAdmitted: true, purpose: "main-customer", label: input.legId,
        baseUrl: input.baseUrl, region: input.region }),
      ...(input.waitAudio ? { waitAudio: input.waitAudio } : {}),
    },
  });
  // The engine renders it with the instance driver inside the same decision (`checkRenderable`), so an XML error still
  // fails before commit.
}

export function parseInboundPlan(value: unknown): InboundDocumentPlan {
  return schema.parse(value);
}

/**
 * `version: 1` plans store the conference join in the TwiML spelling. They are sealed under APP_SECRET, so no
 * migration can rewrite them; they are read here, and only when every attribute is exactly what the v1 builder wrote.
 * Anything else is refused.
 */
const V1_EVENTS = "start end join leave mute hold speaker", V1_CALLBACK = "/api/voice/conference-status";
const v1Conference = z.object({ statusCallback: z.string().url().endsWith(V1_CALLBACK), statusCallbackEvent: z.literal(V1_EVENTS),
  statusCallbackMethod: z.literal("POST"), endConferenceOnExit: z.enum(["true", "false"]), startConferenceOnEnter: z.enum(["true", "false"]),
  muted: z.enum(["true", "false"]), participantLabel: z.string(), beep: z.literal("false"), region: z.string().min(1).optional() }).strict();
function upgradeV1(value: unknown): unknown {
  if (typeof value !== "object" || value === null || (value as { version?: unknown }).version !== 1) return value;
  const v1 = value as { dial?: { conference?: unknown } };
  const c = v1Conference.parse(v1.dial?.conference);
  return { ...v1, version: 2, dial: { ...v1.dial, conference: { label: c.participantLabel, startOnEnter: c.startConferenceOnEnter === "true",
    endOnExit: c.endConferenceOnExit === "true", muted: c.muted === "true", callbackBase: c.statusCallback.slice(0, -V1_CALLBACK.length),
    ...(c.region ? { region: c.region } : {}) } } };
}

interface SealedPlan extends Record<string, unknown> { version: 1; iv: string; tag: string; ciphertext: string }
function key(secret: string): Buffer {
  if (secret.length < 32) throw new Error("plan_encryption_key_missing");
  return createHash("sha256").update("cape/inbound-plan/v1\0").update(secret).digest();
}
/**
 * The sealed plan includes an action URL, so a holder of APP_SECRET can recover the bearer from it. Rotating
 * APP_SECRET makes old documents unreadable but does not invalidate the separate hash-based spend path. There is no
 * plaintext fallback, and keeping the seal grants no replay.
 */
export function sealInboundPlan(plan: InboundDocumentPlan, secret: string): SealedPlan {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(Buffer.from("cape/inbound-plan/v1"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(plan), "utf8"), cipher.final()]);
  return { version: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
}
export function openInboundPlan(value: unknown, secret: string): InboundDocumentPlan {
  const p = z.object({ version: z.literal(1), iv: z.string(), tag: z.string(), ciphertext: z.string() }).strict().parse(value);
  const decipher = createDecipheriv("aes-256-gcm", key(secret), Buffer.from(p.iv, "base64"));
  decipher.setAAD(Buffer.from("cape/inbound-plan/v1"));
  decipher.setAuthTag(Buffer.from(p.tag, "base64"));
  return schema.parse(upgradeV1(JSON.parse(Buffer.concat([decipher.update(Buffer.from(p.ciphertext, "base64")), decipher.final()]).toString("utf8"))));
}
