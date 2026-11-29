/**
 * A suite product as a subscriber of the suite event feed (Library's moments, H11).
 * An outside agent subscribes by hand in Admin, with a URL and a secret an operator pastes.
 * A suite product already paired with Admin does not: it asks Admin for exactly the event types it wants, and Admin
 * keeps one subscription row for it, delivered by the router like any other (the same fan-out, retry, dead letter
 * and delivery log).
 *
 * - **Asked for, never assumed.** Admin makes the row only when the product asks, so an Admin upgrade sends nothing
 *   to anyone, and an older product that never asks gets nothing it cannot read. Asking for no types removes it.
 * - **Signed under the asking product's own feed secret**, over `${timestamp}.${app}.${path}.${body}`
 *   (`signedGatewayPayload`, the LLM gateway's binding), inside the suite's 300 s window: the `app` in the body is
 *   verified, not trusted, and a captured ask cannot be replayed against another route that shares the secret. Both
 *   ends of this route are new together, so no older signer exists to stay compatible with.
 * - **Only the types the product's entry lists** ({@link SUITE_EVENT_SUBSCRIBERS}): a product's credential cannot
 *   subscribe to events it has no moment for.
 * - **The URL is Admin's to know**: the product's origin as Admin resolves it (`originFor`) plus the product's
 *   receiving path below. Nothing in the request names an address.
 * - **No second secret.** Deliveries are signed with {@link subscriberDeliverySecret}, derived from the feed secret
 *   both sides already hold, so pairing with Admin is the only pairing. Admin derives it from the secret that
 *   verified the ask (the one the product holds now), and a product's hourly ask carries a rotation across.
 * - **The receiver checks a delivery with `verifyEventDelivery`** (`./suite-events.ts`), over the raw body, exactly as
 *   an outside subscriber does.
 */

import { z } from "zod/v4";
import { deriveSubkey } from "../env/derive.ts";
import { SIGNATURE_HEADER, signBody, signedGatewayPayload } from "./hmac.ts";
import { FEED_HTTP_TIMEOUT_MS, TIMESTAMP_HEADER } from "./feed-client.ts";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { SUITE_EVENT_TYPES, suiteEventTypeSchema, type SuiteEventType } from "./suite-events.ts";

export const SUITE_SUBSCRIPTION_VERSION = 1 as const;

/** On Admin's origin: a suite product's ask for its own subscription. */
export const SUITE_EVENTS_SUBSCRIPTION_PATH = "/api/events/subscription";

/**
 * The suite products that may subscribe: the path on their own origin Admin delivers to, the name the row wears on
 * Admin's Agent events page, and the only event types the product may ask for. Adding a product is a row here and a
 * receiver at its path; adding a type a product hears is a type here and its handler there.
 */
export const SUITE_EVENT_SUBSCRIBERS = {
  library: {
    path: "/api/suite/events",
    name: "Vulpes Library",
    types: ["corsac.document.completed", "fennec.deal.stage_changed", "cape.call.ended", "cape.call.deleted"],
  },
} as const satisfies Record<string, { path: string; name: string; types: readonly SuiteEventType[] }>;

export type SuiteEventSubscriberApp = keyof typeof SUITE_EVENT_SUBSCRIBERS;
export const SUITE_EVENT_SUBSCRIBER_APPS = Object.keys(SUITE_EVENT_SUBSCRIBERS) as SuiteEventSubscriberApp[];

export const isSuiteEventSubscriber = (app: unknown): app is SuiteEventSubscriberApp =>
  typeof app === "string" && (SUITE_EVENT_SUBSCRIBER_APPS as string[]).includes(app);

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
export type SuiteSubscriptionRequest = z.infer<typeof suiteSubscriptionRequestSchema>;

/** Admin's answer: the types it now delivers, and whether an operator has the row switched on. */
export const suiteSubscriptionAnswerSchema = z.object({
  types: z.array(suiteEventTypeSchema),
  enabled: z.boolean(),
});
export type SuiteSubscriptionAnswer = z.infer<typeof suiteSubscriptionAnswerSchema>;

/** Admin's refusals, as `{ error: <code> }`. */
export const SUITE_SUBSCRIPTION_ERRORS = ["bad_timestamp", "stale_request", "bad_signature", "bad_body", "no_origin"] as const;

/** Why an ask got no answer: each one a different thing for a person to do. */
export type SuiteSubscriptionFailure =
  /** Admin is older than this contract (404 or 405). */
  | "not_offered"
  /** Admin did not take the signature, or has no feed secret for the product. */
  | "refused"
  /** Admin cannot name the product's origin, so it has nowhere to deliver. */
  | "no_origin"
  /** No answer, or a 5xx: tried again. */
  | "unreachable"
  /** An answer this side cannot read. */
  | "unreadable";

export type SuiteSubscriptionResult = { ok: true; answer: SuiteSubscriptionAnswer } | { ok: false; why: SuiteSubscriptionFailure };

/** What an ask's signature covers: the timestamp, the asking product, the route and the exact body. */
export function suiteSubscriptionPayload(timestamp: string, app: string, body: string): string {
  return signedGatewayPayload(timestamp, app, SUITE_EVENTS_SUBSCRIPTION_PATH, body);
}

/** The headers for one ask of exactly `body` by `app`. */
export function signSuiteSubscription(body: string, app: SuiteEventSubscriberApp, feedSecret: string, now: Date = new Date()): Record<string, string> {
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  return {
    "content-type": "application/json",
    accept: "application/json",
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signBody(suiteSubscriptionPayload(timestamp, app, body), feedSecret),
  };
}

/** Asks Admin for the product's subscription. Never throws: run it from a job, which decides when to try again. */
export async function askSuiteSubscription(input: {
  adminOrigin: string;
  /** The product's own feed secret (`CODEFOX_AUTH_FEED_SECRET`). */
  secret: string;
  app: SuiteEventSubscriberApp;
  types: readonly SuiteEventType[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}): Promise<SuiteSubscriptionResult> {
  const body = JSON.stringify(suiteSubscriptionRequestSchema.parse({ v: SUITE_SUBSCRIPTION_VERSION, app: input.app, types: [...input.types] }));
  let res: Response;
  try {
    res = await (input.fetchImpl ?? fetch)(`${input.adminOrigin.replace(/\/+$/, "")}${SUITE_EVENTS_SUBSCRIPTION_PATH}`, {
      method: "POST",
      headers: signSuiteSubscription(body, input.app, input.secret, (input.now ?? (() => new Date()))()),
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(input.timeoutMs ?? FEED_HTTP_TIMEOUT_MS),
    });
  } catch {
    // Never the error itself: it can carry the URL it failed on.
    return { ok: false, why: "unreachable" };
  }
  const json: unknown = await res.json().catch(() => undefined);
  if (res.status === 404 || res.status === 405) return { ok: false, why: "not_offered" };
  if (res.status === 401 || res.status === 403) return { ok: false, why: "refused" };
  if (res.status === 409 && (json as { error?: unknown } | undefined)?.error === "no_origin") return { ok: false, why: "no_origin" };
  if (!res.ok) return { ok: false, why: res.status >= 500 ? "unreachable" : "unreadable" };
  const answer = suiteSubscriptionAnswerSchema.safeParse(json);
  return answer.success ? { ok: true, answer: answer.data } : { ok: false, why: "unreadable" };
}
