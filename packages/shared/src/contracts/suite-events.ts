import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * A product writes an event to its OWN outbox in the transaction of what happened, a producer flushes it to Admin,
 * and Admin delivers to subscriptions. Admin is never on a product's request path.
 * No sensitive bodies: ids and a few enum-like facts, never a transcript, notes, an email body, a document's
 * content or a person's name. A reader fetches those through the product's own access rules. `.strict()` refuses
 * an undeclared field at the producer.
 * Additive changes keep the version; a break bumps it, and receivers accept current and previous for one release.
 */

import { z } from "zod/v4";
import { SIGNATURE_HEADER, signedBodyPayload, verifySignature } from "./hmac.ts";
import { signedHeaders } from "../net/signature-profile.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./signed-request.ts";
import { CALL_DELETE_REASONS, codeShapedId, type AppId } from "./events.ts";

export const SUITE_EVENT_VERSION = 1 as const;

/**
 * Product names in event types. `arctic` is `recall` in `APP_IDS`, so the feed secret and the producer's `app` use
 * the right-hand side.
 */
export const SUITE_EVENT_PRODUCTS = {
  fennec: "fennec",
  arctic: "recall",
  corsac: "corsac",
  cape: "cape",
  library: "library",
  culpeo: "communications",
  pampas: "pampas",
  growth: "growth",
  sechura: "sechura",
} as const satisfies Record<string, AppId>;
export const suiteEventProductSchema = z.enum([
  "fennec", "arctic", "corsac", "cape", "library", "culpeo", "pampas",
  "growth",
  "sechura",
]);

const id = codeShapedId(128);
/** A Culpeo channel's key (`web`, `whatsapp`): a pattern, not a list, so a channel Culpeo gains is not refused here. */
const conversationChannel = z.string().regex(/^[a-z_]{1,32}$/);

/**
 * `subject` is the record ids (the keys are part of the contract), `data` the minimal facts. Add an entry here and
 * nowhere else.
 */
export const SUITE_EVENT_CATALOGUE = {
  "fennec.lead.created": {
    product: "fennec",
    describe: "A lead was created (any route: form, import, MCP, meeting).",
    subject: z.object({ leadId: id }).strict(),
    data: z.object({ source: z.string().max(64).nullable() }).strict(),
  },
  "fennec.deal.stage_changed": {
    product: "fennec",
    describe: "A deal moved to another pipeline stage.",
    subject: z.object({ dealId: id, pipelineId: id.nullable() }).strict(),
    data: z.object({ fromStageId: id.nullable(), toStageId: id }).strict(),
  },
  // A type of its own, not a fact on the stage move: an older reader's strict `data` refuses a field it does not
  // know.
  "fennec.deal.won": {
    product: "fennec",
    describe:
      "A deal was won: it moved into a won stage from any other. A deal reopened and won again is said again. `value` is the deal's value in minor units (cents) of `currency`, or both null when nobody set one. Never the client's name: read the deal through Fennec's tools.",
    subject: z.object({ dealId: id, companyId: id.nullable() }).strict(),
    data: z.object({ value: z.number().int().nullable(), currency: z.string().regex(/^[A-Z]{3}$/).nullable() }).strict(),
  },
  "arctic.meeting.ended": {
    product: "arctic",
    describe: "A meeting ended. `notesReady` says whether enhanced notes exist to read.",
    subject: z.object({ meetingId: id }).strict(),
    data: z.object({ notesReady: z.boolean() }).strict(),
  },
  "arctic.meeting.booked": {
    product: "arctic",
    describe:
      "Someone booked a meeting through a booking link. `ref` is the opaque reference the link carried (another product's own signed reference), or null.",
    subject: z.object({ meetingId: id, bookingTypeId: id }).strict(),
    data: z.object({ ref: z.string().min(1).max(200).nullable() }).strict(),
  },
  // A booking moved or cancelled, with the booked event's `meetingId` and `ref`. The link's id is in `data`, null
  // once the link was deleted. New types, not a field on the booked event: an older reader's strict `data` refuses
  // unknown fields.
  "arctic.meeting.moved": {
    product: "arctic",
    describe:
      "A meeting booked through a booking link moved to another time (the host moved it in their calendar). `startsAt` is the new start; `ref` is the link's opaque reference, as `arctic.meeting.booked` carried it; `bookingTypeId` the link, or null once deleted.",
    subject: z.object({ meetingId: id }).strict(),
    data: z.object({ bookingTypeId: id.nullable(), ref: z.string().min(1).max(200).nullable(), startsAt: z.string().datetime() }).strict(),
  },
  "arctic.meeting.cancelled": {
    product: "arctic",
    describe:
      "A meeting booked through a booking link was cancelled: by the guest (their cancel link) or by the host (in Arctic, or deleted from their calendar). `ref` is the link's opaque reference, as `arctic.meeting.booked` carried it; `bookingTypeId` the link, or null once deleted. Never the guest.",
    subject: z.object({ meetingId: id }).strict(),
    data: z.object({ bookingTypeId: id.nullable(), ref: z.string().min(1).max(200).nullable(), by: z.enum(["guest", "host"]) }).strict(),
  },
  "corsac.document.completed": {
    product: "corsac",
    describe: "Every signer has signed: the document is complete.",
    subject: z.object({ documentId: id }).strict(),
    data: z.object({ recipientCount: z.number().int().min(0).max(10_000) }).strict(),
  },
  "cape.call.ended": {
    product: "cape",
    describe:
      "A customer phone call ended (never an internal one). `transcript` and `notes` say whether either exists yet: Cape writes them after the call, so read the call again before acting on it.",
    subject: z.object({ callId: id }).strict(),
    data: z
      .object({
        direction: z.enum(["inbound", "outbound"]),
        startedAt: z.string().datetime(),
        durationSec: z.number().int().min(0).max(7 * 86_400),
        /** The other party as Cape holds them: the Fennec contact a click-to-call named, or the number's one match; null for none or several. Never the number. */
        fennecContactId: id.nullable(),
        transcript: z.boolean(),
        notes: z.boolean(),
      })
      .strict(),
  },
  "cape.call.wrapped": {
    product: "cape",
    describe:
      "A call from a campaign or a list was wrapped up with an outcome: the outcome's key and its category (Cape's own outcome set), and the list row's reference where the list was fed by another product. Never the number or the note.",
    subject: z.object({ callId: id }).strict(),
    data: z
      .object({
        campaignId: id.nullable(),
        /** The list row's reference, as the product that fed the list wrote it; null for an uploaded one. */
        leadRef: z.string().min(1).max(120).nullable(),
        outcome: z
          .object({
            key: z.string().min(1).max(80),
            category: z.string().min(1).max(40),
            /** What the outcome means in its set: the person asked not to be called (`optOut`), or was reached and spoke (`contact`). */
            flags: z.object({ optOut: z.boolean(), contact: z.boolean() }).strict().optional(),
          })
          .strict(),
      })
      .strict(),
  },
  "cape.call.deleted": {
    product: "cape",
    describe: "Cape deleted a call's recording, transcript and summary, or its wrap-up note (its retention, or an erasure): a copy of what was said on it goes too.",
    subject: z.object({ callId: id }).strict(),
    data: z.object({ reason: z.enum(CALL_DELETE_REASONS) }).strict(),
  },
  "library.version.signed_off": {
    product: "library",
    describe:
      "A version of a page was signed off: put in front of someone outside (added to or published in a room, shared by email or a link pinned to it, recorded as sent another way) or named on screen by a person. `version` is the version's number, `how` the act.",
    subject: z.object({ pageId: id, spaceId: id }).strict(),
    data: z
      .object({
        version: z.number().int().min(1),
        how: z.enum(["room", "share", "outside", "named"]),
        /** The room it went into, for `how: "room"`; null otherwise. */
        roomId: id.nullable(),
      })
      .strict(),
  },
  "library.room.opened": {
    product: "library",
    describe: "Someone outside opened a room: their first open, then at most once a day each. `inviteeId` is the room's own id for them, never their address.",
    subject: z.object({ roomId: id, spaceId: id }).strict(),
    data: z.object({ inviteeId: id }).strict(),
  },
  "library.share.opened": {
    product: "library",
    describe: "A page shared by email or by link was opened outside: the first open, then at most once a day for each share. A link names no person.",
    subject: z.object({ shareId: id, pageId: id }).strict(),
    data: z.object({ kind: z.enum(["email", "link"]), version: z.number().int().min(1) }).strict(),
  },
  "library.room.question_asked": {
    product: "library",
    describe: "Someone outside asked a question in a room's question box. Read the question through Library's agent tools.",
    subject: z.object({ roomId: id, spaceId: id, questionId: id }).strict(),
    data: z.object({ inviteeId: id }).strict(),
  },
  "culpeo.conversation.opened": {
    product: "culpeo",
    describe:
      "A customer started a support conversation. `channel` is where they wrote from (`web` for the chat widget, `whatsapp`). Never what they wrote, their name or their address: read the conversation through Culpeo's tools.",
    subject: z.object({ conversationId: id, inboxId: id }).strict(),
    data: z.object({ channel: conversationChannel }).strict(),
  },
  "culpeo.conversation.resolved": {
    product: "culpeo",
    describe:
      "A person marked a support conversation resolved. `openedAt` is when the customer started it. A customer who writes again reopens it, so one conversation can be resolved more than once.",
    subject: z.object({ conversationId: id, inboxId: id }).strict(),
    data: z.object({ channel: conversationChannel, openedAt: z.string().datetime() }).strict(),
  },
  // A form's name is the one title an event carries, and `url` the one address, for a reader with no Pampas access.
  // What the respondent wrote stays in Pampas.
  "pampas.response.submitted": {
    product: "pampas",
    describe:
      "A form was answered: a response was submitted, or one held as suspected spam was accepted. Once for each response, never for a test. `formName` is the form's name as its owner wrote it, `submittedAt` when it was answered, and `url` opens the response in Pampas. Never an answer or who answered: read the response through Pampas' agent tools.",
    subject: z.object({ formId: id, responseId: id }).strict(),
    data: z.object({ formName: z.string().max(200), submittedAt: z.string().datetime(), url: z.string().url().max(2000).regex(/^https?:\/\//) }).strict(),
  },
  "growth.form.signed_up": {
    product: "growth",
    describe: "Someone signed up on a Swift form: confirmed at once, or waiting to confirm by email. Never their address or answers: read the contact through Swift's tools.",
    subject: z.object({ signupId: id, formId: id, contactId: id }).strict(),
    data: z.object({ state: z.enum(["confirmed", "pending"]) }).strict(),
  },
  "growth.campaign.sent": {
    product: "growth",
    describe: "A Swift campaign finished sending: `handed` is how many messages went to the mail service.",
    subject: z.object({ campaignId: id }).strict(),
    data: z.object({ handed: z.number().int().min(0).max(100_000_000) }).strict(),
  },
  "growth.post.published": {
    product: "growth",
    describe: "A Swift social post went out: `networks` names the networks it reached. Never its words.",
    subject: z.object({ postId: id }).strict(),
    data: z.object({ networks: z.array(z.string().regex(/^[a-z_]{1,32}$/)).min(1).max(30) }).strict(),
  },
  "growth.outreach.replied": {
    product: "growth",
    describe: "Someone replied to an email of a Swift outreach sequence: their sequence stopped and the reply waits in Swift's Inbox. Never what they wrote or their address: read the reply through Swift's tools.",
    subject: z.object({ enrolmentId: id, sequenceId: id, contactId: id }).strict(),
    data: z.object({}).strict(),
  },
  "sechura.item.done": {
    product: "sechura",
    describe:
      "An item on a work board was finished: its main status moved into a done one from any other. An item reopened and finished again is said again. Only on boards open to everyone at the company, and never its title: read the item through Sechura's tools.",
    subject: z.object({ itemId: id, boardId: id }).strict(),
    data: z.object({}).strict(),
  },
  "sechura.item.late": {
    product: "sechura",
    describe:
      "An item on a work board passed its due day and is not finished: said once for each due day, within the hour after that day ends where the workspace is. Only on boards open to everyone at the company, and never its title: read the item through Sechura's tools.",
    subject: z.object({ itemId: id, boardId: id }).strict(),
    data: z.object({}).strict(),
  },
} as const;

export type SuiteEventType = keyof typeof SUITE_EVENT_CATALOGUE;
export const SUITE_EVENT_TYPES = Object.keys(SUITE_EVENT_CATALOGUE) as SuiteEventType[];
export const suiteEventTypeSchema = z.enum(
  SUITE_EVENT_TYPES as [SuiteEventType, ...SuiteEventType[]],
);

/** The envelope. `subject` and `data` are checked against the catalogue by {@link validateSuiteEvent}. */
export const suiteEventSchema = z.object({
  v: z.literal(SUITE_EVENT_VERSION),
  /** Unique per product; the receiver's unique index is (product, id). Generated once, inside the producing transaction. */
  id: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  type: suiteEventTypeSchema,
  product: suiteEventProductSchema,
  occurredAt: z.string().datetime(),
  /** The tenant, as the producing product knows it; `null` for a single-tenant install. */
  orgId: id.nullable(),
  subject: z.record(z.string(), z.string()),
  data: z.record(z.string(), z.unknown()),
});
export type SuiteEvent = z.infer<typeof suiteEventSchema>;

export type SuiteEventValidation = { ok: true; event: SuiteEvent } | { ok: false; error: string };

/** Envelope shape, type belongs to the claimed product, and `subject` / `data` match that type's schemas exactly. */
export function validateSuiteEvent(input: unknown): SuiteEventValidation {
  const envelope = suiteEventSchema.safeParse(input);
  if (!envelope.success) {
    return { ok: false, error: envelope.error.issues[0]?.message ?? "invalid envelope" };
  }
  const event = envelope.data;
  const entry = SUITE_EVENT_CATALOGUE[event.type];
  if (entry.product !== event.product) {
    return { ok: false, error: `${event.type} is not a ${event.product} event` };
  }
  const subject = entry.subject.safeParse(event.subject);
  if (!subject.success) return { ok: false, error: `subject: ${subject.error.issues[0]?.message}` };
  const data = entry.data.safeParse(event.data);
  if (!data.success) return { ok: false, error: `data: ${data.error.issues[0]?.message}` };
  return { ok: true, event };
}

/** Producer-side builder: generates nothing, so the caller owns the id and the timestamp. */
export function buildSuiteEvent<T extends SuiteEventType>(args: {
  id: string;
  type: T;
  occurredAt?: Date;
  orgId: string | null;
  subject: z.input<(typeof SUITE_EVENT_CATALOGUE)[T]["subject"]>;
  data: z.input<(typeof SUITE_EVENT_CATALOGUE)[T]["data"]>;
}): SuiteEvent {
  const result = validateSuiteEvent({
    v: SUITE_EVENT_VERSION,
    id: args.id,
    type: args.type,
    product: SUITE_EVENT_CATALOGUE[args.type].product,
    occurredAt: (args.occurredAt ?? new Date()).toISOString(),
    orgId: args.orgId,
    subject: args.subject,
    data: args.data,
  });
  if (!result.ok) throw new Error(`invalid suite event ${args.type}: ${result.error}`);
  return result.event;
}

/** Same ceiling as the MCP rail's batch. */
export const MAX_SUITE_EVENTS_PER_BATCH = 200;

export const suiteEventBatchSchema = z.object({
  v: z.literal(SUITE_EVENT_VERSION),
  events: boundedArray(suiteEventSchema, MAX_SUITE_EVENTS_PER_BATCH, 1),
});
export type SuiteEventBatch = z.infer<typeof suiteEventBatchSchema>;

/** Headers on a delivery to a subscriber. The signature is the suite's usual `sha256=<hex>` over `${timestamp}.${rawBody}`. */
export const EVENT_ID_HEADER = "x-codefox-event-id";
export const EVENT_TYPE_HEADER = "x-codefox-event-type";

/**
 * No types means every type. No tenant filter on purpose: `orgId` is the producing product's own id, so a
 * subscriber filters on it after verifying the signature.
 */
export function eventMatchesSubscription(
  event: Pick<SuiteEvent, "type">,
  sub: { types: readonly string[] },
): boolean {
  return sub.types.length === 0 || sub.types.includes(event.type);
}

/** The three headers (plus content-type) Admin sends for one delivery of `rawBody`. */
export function signEventDelivery(args: {
  rawBody: string;
  secret: string;
  event: Pick<SuiteEvent, "id" | "type">;
  now?: Date;
}): Record<string, string> {
  return signedHeaders({
    body: args.rawBody,
    secret: args.secret,
    now: args.now,
    headers: {
      "content-type": "application/json",
      [EVENT_ID_HEADER]: args.event.id,
      [EVENT_TYPE_HEADER]: args.event.type,
    },
    profile: { kind: "timestamped", header: SIGNATURE_HEADER, timestampHeader: TIMESTAMP_HEADER },
  });
}

/** Verifies over the RAW body and bounds replay to `maxSkewSeconds`. Returns a reason rather than throwing. */
export function verifyEventDelivery(args: {
  rawBody: string | Uint8Array;
  secret: string;
  headers: { timestamp: string | null | undefined; signature: string | null | undefined };
  maxSkewSeconds?: number;
  now?: Date;
}): { ok: true } | { ok: false; reason: "bad_timestamp" | "stale" | "bad_signature" } {
  const ts = args.headers.timestamp;
  if (!ts || !/^\d+$/.test(ts)) return { ok: false, reason: "bad_timestamp" };
  const nowSeconds = Math.floor((args.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - Number(ts)) > (args.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS)) {
    return { ok: false, reason: "stale" };
  }
  const raw =
    typeof args.rawBody === "string" ? args.rawBody : Buffer.from(args.rawBody).toString("utf8");
  return verifySignature(signedBodyPayload(ts, raw), args.secret, args.headers.signature)
    ? { ok: true }
    : { ok: false, reason: "bad_signature" };
}
