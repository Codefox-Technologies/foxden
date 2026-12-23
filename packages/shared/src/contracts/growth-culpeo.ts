import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";

/**
 * Growth and Culpeo: an outreach sequence's WhatsApp step goes as an approved template from Culpeo's one WhatsApp
 * number, and what came back reaches Growth (Growth's outreach, DESIGN 8.4).
 *
 * - **Send** (`whatsapp.send`): one approved template to a Fennec contact, by Growth's
 *   reference for the step (a repeat sends nothing twice), with the variables filled. Never a number: Culpeo reads the
 *   person's number from Fennec itself. Culpeo answers the delivery it queued, or its refusal in its own words (no
 *   WhatsApp connected, no number in Fennec, Meta's own rules: a marketing template is not delivered to a United States
 *   number).
 * - **Templates** (`whatsapp.templates`): the approved templates of Culpeo's business account, for the
 *   step's picker.
 * - **What came back** (`whatsapp.heard`): the person wrote, opted out, a template went,
 *   was read (where their WhatsApp sends read receipts) or failed (Meta's code, as `meta_<n>`), a template was paused, or
 *   the person agreed. By the step's reference where there is one, and by Fennec contact. Once per `key`. Growth reads it
 *   with `readCulpeoWhatsAppEvent`, which takes a kind it does not know yet as accepted and ignored; Culpeo takes a 400
 *   (a Growth from before a kind) as final for that report and does not ask again.
 * - **Still on?** (`step.active`): before each try at a Growth template, Culpeo asks whether
 *   the step is still on, and sends nothing when Growth says no or does not answer (fail closed).
 *
 * Support and marketing hand people to each other over the same pair:
 *
 * - **Hand a mention to support** (`conversation.hand_over`): a public mention from Growth's inbox opens a conversation
 *   in Culpeo, held by people (Culpeo's agent never answers it by itself), carrying who the person is as far as Growth
 *   knows (a name, a handle, an email address only when a person typed one), what they wrote, its public address, the
 *   item in Growth and who handed it over. Once per mention: asked again, Culpeo answers the same conversation. The
 *   answer is the conversation and its address in Culpeo, or Culpeo's refusal in its own words. Growth writes no reply:
 *   the reply is Culpeo's, and reaches the person by email only when an address came with the hand-over.
 * - **Is support talking to them?** (`conversation.open_with`): whether an email address has a conversation in Culpeo that
 *   is not resolved, and since when. Yes or no and a time, never a word of it, its subject or who holds it. Growth asks
 *   before an outreach email goes, and waits while the answer is yes, or while a Culpeo that has the door does not
 *   answer (never read as a no).
 *
 * An older Culpeo answers both 404, which Growth reads as "not offered": no hand-over is made, and outreach goes on.
 *
 * With one secret per pair, `GROWTH_CULPEO_SECRET`, through the suite door (`../suite/door.ts`).
 */

const id = codeShapedId(120);
const ref = z.string().min(1).max(120);
export const WHATSAPP_TEMPLATE_CATEGORIES = ["MARKETING", "UTILITY", "AUTHENTICATION"] as const;

export const growthWhatsAppTemplateSchema = z.object({
  name: z.string().min(1).max(512),
  language: z.string().min(2).max(15),
  category: z.enum(WHATSAPP_TEMPLATE_CATEGORIES),
});
export type GrowthWhatsAppTemplate = z.infer<typeof growthWhatsAppTemplateSchema>;

export const growthWhatsAppSendSchema = z.object({
  /** Growth's reference for the step: the delivery's key, and what Culpeo's reports name. */
  ref,
  fennecContactId: id,
  template: growthWhatsAppTemplateSchema,
  /** The template's body variables in order ({{1}}, {{2}}...). */
  variables: boundedArray(z.string().max(1024), 10),
});
export type GrowthWhatsAppSend = z.infer<typeof growthWhatsAppSendSchema>;

const refusal = z.object({ ok: z.literal(false), reason: z.string().min(1).max(80), words: z.string().min(1).max(500) });

/** Where a replayed delivery stands in Culpeo: still to go (or retrying), went, cancelled, or given up (dead). */
export const GROWTH_WHATSAPP_DELIVERY_STATES = ["waiting", "sent", "cancelled", "dead"] as const;
export const growthWhatsAppSendResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    deliveryId: z.string().min(1).max(120),
    replay: z.boolean(),
    /** On a replay, where the delivery stands: a cancelled or dead one never went, so the step is not sent. */
    delivery: z.enum(GROWTH_WHATSAPP_DELIVERY_STATES).optional(),
  }),
  refusal,
]);
export type GrowthWhatsAppSendResponse = z.infer<typeof growthWhatsAppSendResponseSchema>;

export const growthWhatsAppTemplatesRequestSchema = z.object({});
export const growthWhatsAppTemplatesResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), templates: boundedArray(growthWhatsAppTemplateSchema.extend({ status: z.string().min(1).max(40) }), 250) }),
  refusal,
]);
export type GrowthWhatsAppTemplatesResponse = z.infer<typeof growthWhatsAppTemplatesResponseSchema>;

/**
 * `read`: Meta's read receipt for a template Growth asked for, after (or instead of) `delivered`. It is a
 * fact only where the person's WhatsApp sends receipts: no `read` is never "not read".
 */
export const CULPEO_WHATSAPP_EVENT_KINDS = ["wrote", "opted_out", "delivered", "failed", "template_paused", "agreed", "read"] as const;
export type CulpeoWhatsAppEventKind = (typeof CULPEO_WHATSAPP_EVENT_KINDS)[number];

const culpeoWhatsAppEventFields = {
  /** Culpeo's own once-key for the report. */
  key: z.string().min(1).max(200),
  kind: z.enum(CULPEO_WHATSAPP_EVENT_KINDS),
  /** The step's reference, for a report about a template Growth asked for; null for one about the person. */
  ref: ref.nullable(),
  fennecContactId: id.nullable(),
  /** Meta's code for a failure, as `meta_<n>` (131049: the person's marketing limit for now). */
  code: z.string().regex(/^[a-z0-9_]{1,40}$/).nullable(),
  /** The template a pause is about. */
  template: z.string().min(1).max(512).nullable(),
  at: z.string().datetime(),
};
export const culpeoWhatsAppEventSchema = z.object(culpeoWhatsAppEventFields);
export type CulpeoWhatsAppEvent = z.infer<typeof culpeoWhatsAppEventSchema>;

/**
 * How Growth reads a report: the two products are deployed at different times, so a well-formed report of a
 * kind this build does not know (a newer Culpeo's) is `unknown`, answered accepted and acted on by nothing, never
 * refused; anything else wrong with it is `invalid`.
 */
export type CulpeoWhatsAppEventRead = { state: "known"; event: CulpeoWhatsAppEvent } | { state: "unknown"; kind: string } | { state: "invalid" };
const culpeoWhatsAppEnvelopeSchema = z.object({ ...culpeoWhatsAppEventFields, kind: z.string().regex(/^[a-z_]{1,40}$/) });
export function readCulpeoWhatsAppEvent(body: unknown): CulpeoWhatsAppEventRead {
  const known = culpeoWhatsAppEventSchema.safeParse(body);
  if (known.success) return { state: "known", event: known.data };
  const envelope = culpeoWhatsAppEnvelopeSchema.safeParse(body);
  return envelope.success && !(CULPEO_WHATSAPP_EVENT_KINDS as readonly string[]).includes(envelope.data.kind) ? { state: "unknown", kind: envelope.data.kind } : { state: "invalid" };
}

export const culpeoWhatsAppReceiptSchema = z.object({ accepted: z.literal(true), replay: z.boolean() });

export const culpeoStepRequestSchema = z.object({ ref });
export const culpeoStepResponseSchema = z.object({ active: z.boolean(), at: z.string().datetime() });
/** Meta's reason a marketing template does not go to a United States number, said the same at both ends. */
export const WHATSAPP_US_MARKETING_WORDS = "Meta does not deliver marketing templates to United States numbers. Use a utility template, or skip this step.";

/** The most of what was written that a hand-over carries. */
export const GROWTH_HANDOVER_WORDS_MAX = 4000;

const email = z.string().trim().toLowerCase().email().max(320);
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");

export const growthHandoverSchema = z.object({
  /** Growth's id of the mention: the hand-over's key, so a repeat opens nothing twice. */
  mentionId: id,
  /** The person, as far as Growth knows them: a public name or a handle, or the name a person typed. */
  name: z.string().trim().min(1).max(200),
  handle: z.string().trim().max(200).nullable(),
  /** Only an address a person typed, or the address of a contact Growth already holds: never a guess. */
  email: email.nullable(),
  /** What they wrote; empty where the source's terms keep its words in Growth. */
  words: z.string().max(GROWTH_HANDOVER_WORDS_MAX),
  /** The source by name: "Bluesky", "Hacker News". */
  source: z.string().trim().min(1).max(80),
  /** The mention's public address, and the item in Growth. */
  mentionUrl: webUrl,
  itemUrl: webUrl,
  /** Who handed it over. */
  staffName: z.string().trim().min(1).max(200),
  staffEmail: email,
  /** A line of their own for support. */
  note: z.string().trim().max(500).nullable(),
});
export type GrowthHandover = z.infer<typeof growthHandoverSchema>;

export const growthHandoverResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    conversationId: z.string().min(1).max(120),
    /** The conversation's address in Culpeo, for a signed-in member of the support team. */
    url: webUrl,
    /** The inbox it is in, by name. */
    inbox: z.string().min(1).max(200),
    /** False: the same mention asked again, the same conversation. */
    created: z.boolean(),
  }),
  refusal,
]);
export type GrowthHandoverResponse = z.infer<typeof growthHandoverResponseSchema>;

export const growthSupportRequestSchema = z.object({ email });
/** `since`: when the oldest such conversation began; null when there is none. Nothing about what is said in it. */
export const growthSupportResponseSchema = z.object({ open: z.boolean(), since: z.string().datetime().nullable() });
export type GrowthSupportResponse = z.infer<typeof growthSupportResponseSchema>;
