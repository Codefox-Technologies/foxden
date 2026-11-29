import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * The suite event feed: "a lead was created", "a meeting ended", "a document was
 * signed", as a signed event an always-on agent can act on.
 *
 * It is the MCP audit rail's shape on purpose (`./mcp-events.ts`), not a third
 * channel: each product writes an event to its OWN outbox in the same transaction
 * as the thing that happened, a producer flushes that outbox to Admin
 * (`./suite-events-client.ts`, HMAC under the pushing app's own feed secret, idempotent
 * by `(product, id)`), and Admin's router delivers to the subscriptions an operator
 * configured. Admin is never on a product's request path: if it is down the outbox
 * grows and drains later.
 *
 * **No sensitive bodies.** An event names what happened and to which records, with ids
 * and a few enum-like facts. It never carries a transcript, notes, an email body, a
 * document's content or a person's name; an agent that wants them reads them through
 * the product's MCP server, with its own credentials, which is also what makes the
 * product's access rules apply. `.strict()` on every payload makes that a test, not a
 * convention: a field added without a schema change is refused at the producer.
 *
 * Same version rule as `MCP_EVENT_VERSION`: additive changes keep the number, a break
 * bumps it and receivers accept current and previous for one release.
 */

import { z } from "zod/v4";
import { SIGNATURE_HEADER, signedBodyPayload, verifySignature } from "./hmac.ts";
import { signedHeaders } from "../net/signature-profile.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./feed-client.ts";
import { CALL_DELETE_REASONS, codeShapedId, type AppId } from "./events.ts";

export const SUITE_EVENT_VERSION = 1 as const;

/**
 * The product names an agent sees in an event type. `arctic` is `recall` in the
 * grant/feed vocabulary (`APP_IDS`), so the feed secret and the producer's `app` use the
 * right-hand side.
 */
export const SUITE_EVENT_PRODUCTS = {
  fennec: "fennec",
  arctic: "recall",
  corsac: "corsac",
  cape: "cape",
  library: "library",
} as const satisfies Record<string, AppId>;
export const suiteEventProductSchema = z.enum(["fennec", "arctic", "corsac", "cape", "library"]);

const id = codeShapedId(128);

/**
 * The catalogue. `subject` is the record ids the event is about (the keys are part of
 * the contract), `data` the minimal facts. Add an entry here and nowhere else: the
 * producers and the router read this table.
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
  "arctic.meeting.ended": {
    product: "arctic",
    describe: "A meeting ended. `notesReady` says whether enhanced notes exist to read.",
    subject: z.object({ meetingId: id }).strict(),
    data: z.object({ notesReady: z.boolean() }).strict(),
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
 * A subscription's filter: no types means every type. There is no tenant filter on purpose:
 * an event's `orgId` is the producing product's own id for its tenant, which Admin's orgs
 * are not, so a subscriber filters on it after verifying the signature.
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

/**
 * The subscriber's check. Verifies the
 * signature over the RAW body and bounds replay to `maxSkewSeconds`. Returns a reason
 * rather than throwing so a receiver can log why it said 401.
 */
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
