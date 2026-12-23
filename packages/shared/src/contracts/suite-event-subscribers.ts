/**
 * A suite product asks Admin for its own event subscription.
 * - Admin makes the row only when asked, so an older product gets nothing it cannot read. Asking for no types
 * removes it.
 * - Signed over `signedGatewayPayload` with the asker's feed secret, 300 s window: the `app` in the body is
 * verified, not trusted.
 * - Only the types its entry in {@link SUITE_EVENT_SUBSCRIBERS} lists.
 * - The request names no address: Admin resolves the product's origin itself.
 * - Deliveries are signed with {@link subscriberDeliverySecret}, derived from the secret that verified the ask, so
 * the hourly ask carries a rotation across. Check one with `verifyEventDelivery` over the raw body.
 */

import { z } from "zod/v4";
import { deriveSubkey } from "../env/derive.ts";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { SUITE_EVENT_TYPES, suiteEventTypeSchema, type SuiteEventType } from "./suite-events.ts";

export const SUITE_SUBSCRIPTION_VERSION = 1 as const;

/**
 * The receiving path, the name Admin shows, and the only event types the product may ask for. A new type needs its
 * handler in the product.
 */
export const SUITE_EVENT_SUBSCRIBERS = {
  library: {
    path: "/api/suite/events",
    name: "Vulpes Library",
    types: ["corsac.document.completed", "fennec.deal.stage_changed", "cape.call.ended", "cape.call.deleted"],
  },
  // Growth's studio: a routine that drafts after a meeting (asked for only while one exists); outreach: a meeting booked
  // through a booking link an outreach email carried stops that person's sequence (asked for while outreach is linked
  // to Arctic), what came of a call a sequence put on Cape's list (asked for while a sequence has a call step), and a
  // deal moved in Fennec, which stops its people's sequences (asked for while anyone is in one). A booking moved or
  // cancelled in Arctic, which outreach shows on the person and takes out of "Meetings booked" (asked for with the booking).
  growth: {
    path: "/api/suite/events",
    name: "Swift Growth",
    types: ["arctic.meeting.ended", "arctic.meeting.booked", "cape.call.wrapped", "fennec.deal.stage_changed", "arctic.meeting.moved", "arctic.meeting.cancelled"],
  },
  // Sechura's automations: a board's "when this happens in another app" trigger. Asked for only while an automation
  // names the event (a deal moved or won, a lead created, a meeting ended, booked, moved or cancelled, a document signed, a
  // customer call ended or wrapped up). A deleted call has no moment: Sechura keeps nothing of what was said on one.
  sechura: {
    path: "/api/suite/events",
    name: "Sechura",
    types: ["fennec.deal.stage_changed", "fennec.deal.won", "fennec.lead.created", "arctic.meeting.ended", "arctic.meeting.booked", "arctic.meeting.moved", "arctic.meeting.cancelled", "corsac.document.completed", "cape.call.ended", "cape.call.wrapped"],
  },
} as const satisfies Record<string, { path: string; name: string; types: readonly SuiteEventType[] }>;

/**
 * Types an older Admin does not know, which makes it refuse the whole ask (400). A product so refused asks again
 * without them and keeps the rest; the next hourly ask tries them again.
 */
export const LATER_SUBSCRIBER_TYPES: readonly SuiteEventType[] = ["arctic.meeting.moved", "arctic.meeting.cancelled", "fennec.deal.won"];

export type SuiteEventSubscriberApp = keyof typeof SUITE_EVENT_SUBSCRIBERS;
export const SUITE_EVENT_SUBSCRIBER_APPS = Object.keys(SUITE_EVENT_SUBSCRIBERS) as SuiteEventSubscriberApp[];

/** The purpose a delivery secret is derived under. Never change it: both ends compute it. */
const DELIVERY_PURPOSE = "suite-events:deliver:v1";

/** The secret Admin signs a suite product's deliveries with, and the product verifies them with. */
export function subscriberDeliverySecret(feedSecret: string): string {
  return deriveSubkey(feedSecret, DELIVERY_PURPOSE);
}

export const suiteSubscriptionRequestSchema = z
  .object({
    v: z.literal(SUITE_SUBSCRIPTION_VERSION),
    app: z.enum(SUITE_EVENT_SUBSCRIBER_APPS as [SuiteEventSubscriberApp, ...SuiteEventSubscriberApp[]]),
    /** Exactly the types wanted now; empty removes the subscription. */
    types: boundedArray(suiteEventTypeSchema, SUITE_EVENT_TYPES.length).refine((t) => new Set(t).size === t.length, { message: "duplicate_type" }),
  })
  .strict()
  .refine((r) => r.types.every((t) => (SUITE_EVENT_SUBSCRIBERS[r.app].types as readonly string[]).includes(t)), { message: "type_not_allowed", path: ["types"] });
/** Admin's answer: the types it now delivers, and whether an operator has the row switched on. */
export const suiteSubscriptionAnswerSchema = z.object({
  types: z.array(suiteEventTypeSchema),
  enabled: z.boolean(),
});
export type SuiteSubscriptionAnswer = z.infer<typeof suiteSubscriptionAnswerSchema>;

