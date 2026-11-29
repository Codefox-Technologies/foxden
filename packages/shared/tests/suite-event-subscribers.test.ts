import { describe, expect, it } from "vitest";
import { SIGNATURE_HEADER, signedBodyPayload, signedGatewayPayload, verifySignature } from "../src/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import { buildSuiteEvent, signEventDelivery, verifyEventDelivery } from "../src/contracts/suite-events.ts";
import {
  SUITE_EVENTS_SUBSCRIPTION_PATH,
  askSuiteSubscription,
  isSuiteEventSubscriber,
  subscriberDeliverySecret,
  suiteSubscriptionRequestSchema,
} from "../src/contracts/suite-event-subscribers.ts";

const FEED = "library-feed-secret-0123456789abcdefghij";
const when = new Date("2026-11-10T10:00:00.000Z");

describe("a suite product's own subscription", () => {
  it("names only the products that may subscribe", () => {
    expect(isSuiteEventSubscriber("library")).toBe(true);
    expect(isSuiteEventSubscriber("fennec")).toBe(false);
    expect(isSuiteEventSubscriber(undefined)).toBe(false);
  });

  it("refuses an unknown type, a repeated type and any field the contract does not name", () => {
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: ["corsac.document.completed"] }).success).toBe(true);
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: [] }).success).toBe(true);
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: ["corsac.document.voided"] }).success).toBe(false);
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: ["fennec.lead.created", "fennec.lead.created"] }).success).toBe(false);
    // An address in the ask would let a product point Admin anywhere: Admin knows the product's origin itself.
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: [], url: "https://evil.example" }).success).toBe(false);
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "fennec", types: [] }).success).toBe(false);
    // A catalogue type the product's entry does not list: Library has no moment for a new lead.
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: ["fennec.lead.created"] }).success).toBe(false);
    // H14: a Cape call's end and its deletion, which Library hears for its phone calls.
    expect(suiteSubscriptionRequestSchema.safeParse({ v: 1, app: "library", types: ["cape.call.ended", "cape.call.deleted"] }).success).toBe(true);
  });

  it("derives a delivery secret both ends agree on, never the feed secret itself", () => {
    const a = subscriberDeliverySecret(FEED);
    // Pinned: both ends compute it, so a change to the purpose or the derivation is a broken link on every box.
    expect(a).toBe("lThv5QiuG9Son3UWHGOjM5qJeZOWm_5ssandtS9nQnc");
    expect(a).not.toBe(FEED);
    expect(a).not.toBe(subscriberDeliverySecret(`${FEED}x`));
    // A delivery signed by Admin with it is what the receiver's ordinary check accepts.
    const event = buildSuiteEvent({ id: "soe_0123456789", type: "corsac.document.completed", orgId: "org_example.com", subject: { documentId: "doc_1" }, data: { recipientCount: 1 } });
    const rawBody = JSON.stringify(event);
    const headers = signEventDelivery({ rawBody, secret: a, event, now: when });
    const check = (secret: string) => verifyEventDelivery({ rawBody, secret, headers: { timestamp: headers[TIMESTAMP_HEADER], signature: headers[SIGNATURE_HEADER] }, now: when });
    expect(check(a)).toEqual({ ok: true });
    // The feed secret alone does not verify a delivery: a captured feed request is no delivery, and the reverse.
    expect(check(FEED)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("signs the ask over the timestamp, the product, the route and the exact body, under the feed secret", async () => {
    let seen: { url: string; body: string; headers: Record<string, string> } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, body: String(init.body), headers: init.headers as Record<string, string> };
      return Response.json({ types: ["corsac.document.completed"], enabled: true });
    }) as unknown as typeof fetch;
    const got = await askSuiteSubscription({ adminOrigin: "https://admin.example.com/", secret: FEED, app: "library", types: ["corsac.document.completed"], fetchImpl, now: () => when });
    expect(got).toEqual({ ok: true, answer: { types: ["corsac.document.completed"], enabled: true } });
    expect(seen!.url).toBe(`https://admin.example.com${SUITE_EVENTS_SUBSCRIPTION_PATH}`);
    const ts = seen!.headers[TIMESTAMP_HEADER]!;
    expect(verifySignature(signedGatewayPayload(ts, "library", SUITE_EVENTS_SUBSCRIPTION_PATH, seen!.body), FEED, seen!.headers[SIGNATURE_HEADER])).toBe(true);
    // Bound to the route: the same signature over the bare body (what /api/events checks) does not verify.
    expect(verifySignature(signedBodyPayload(ts, seen!.body), FEED, seen!.headers[SIGNATURE_HEADER])).toBe(false);
    expect(JSON.parse(seen!.body)).toEqual({ v: 1, app: "library", types: ["corsac.document.completed"] });
  });

  it("says why it got no answer, and never throws", async () => {
    const answering = (status: number, body: unknown = {}) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
    const ask = (fetchImpl: typeof fetch) => askSuiteSubscription({ adminOrigin: "https://admin.example.com", secret: FEED, app: "library", types: [], fetchImpl });
    expect(await ask(answering(404))).toEqual({ ok: false, why: "not_offered" });
    expect(await ask(answering(401))).toEqual({ ok: false, why: "refused" });
    expect(await ask(answering(403))).toEqual({ ok: false, why: "refused" });
    expect(await ask(answering(409, { error: "no_origin" }))).toEqual({ ok: false, why: "no_origin" });
    expect(await ask(answering(503))).toEqual({ ok: false, why: "unreachable" });
    expect(await ask(answering(200, { types: "all" }))).toEqual({ ok: false, why: "unreadable" });
    expect(await ask((async () => { throw new Error("connect ECONNREFUSED https://admin.example.com"); }) as unknown as typeof fetch)).toEqual({ ok: false, why: "unreachable" });
  });
});
