import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildSuiteEvent, verifyEventDelivery } from "@codefox/shared/contracts/suite-events.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";

/**
 * A suite product's own subscription (H11, 0042) against real Postgres and a local receiver standing in for Library:
 * the row its ask makes, the router delivering to the product's own origin signed with the derived key, an operator's
 * pause standing, and no types removing it.
 */
describe("a suite product's own event subscription", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let svc: typeof import("@/modules/suite-events/service");
  let server: Server;
  let url: string;
  const received: { headers: Record<string, unknown>; body: string }[] = [];
  const FEED = "library-feed-secret-for-integration-0123456789";
  let seq = 0;
  const signed = () =>
    buildSuiteEvent({ id: `soe_app_${Date.now()}_${seq++}`, type: "corsac.document.completed", orgId: "org_example.com", subject: { documentId: "doc_1" }, data: { recipientCount: 2 } });
  const lead = () => buildSuiteEvent({ id: `soe_app_lead_${Date.now()}_${seq++}`, type: "fennec.lead.created", orgId: null, subject: { leadId: "led_1" }, data: { source: null } });

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    svc = await import("@/modules/suite-events/service");
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.statusCode = 200;
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/suite/events`;
  });

  beforeEach(async () => {
    received.length = 0;
    await db.delete(schema.eventSubscriptions);
    await db.delete(schema.suiteEvents);
  });

  afterAll(async () => {
    server.close();
    await db.delete(schema.eventSubscriptions);
    await db.delete(schema.suiteEvents);
  });

  it("delivers only the asked types to the product's own origin, signed with the derived key", async () => {
    expect(await svc.setAppSubscription(db, { app: "library", types: ["corsac.document.completed"], url, deliverySecret: subscriberDeliverySecret(FEED) })).toEqual({ types: ["corsac.document.completed"], enabled: true });
    // Asked again (the hourly ask): still one row.
    await svc.setAppSubscription(db, { app: "library", types: ["corsac.document.completed"], url, deliverySecret: subscriberDeliverySecret(FEED) });
    const rows = await db.select().from(schema.eventSubscriptions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ app: "library", name: "Vulpes Library", types: ["corsac.document.completed"] });

    const e = signed();
    expect((await svc.ingestSuiteEvents(db, [e, lead()])).deliveries).toBe(1);
    // No test seam: the product's own origin host is what lets a private address through.
    expect(await svc.deliverDue(db)).toEqual({ attempted: 1, delivered: 1 });
    const got = received[0]!;
    const headers = { timestamp: got.headers["x-codefox-timestamp"] as string, signature: got.headers["x-codefox-signature"] as string };
    expect(verifyEventDelivery({ rawBody: got.body, secret: subscriberDeliverySecret(FEED), headers })).toEqual({ ok: true });
    // The feed secret itself is not what it is signed with.
    expect(verifyEventDelivery({ rawBody: got.body, secret: FEED, headers }).ok).toBe(false);
    expect(JSON.parse(got.body).id).toBe(e.id);
  });

  it("never lets an operator's row reach the same private address", async () => {
    const created = await svc.createSubscription(db, { name: "agent", url: "https://agent.example.com/hook", secret: "a-secret-of-sufficient-length", actorIdentityId: null as unknown as string, lookup: async () => [{ address: "93.184.216.34", family: 4 }] });
    await db.update(schema.eventSubscriptions).set({ url }).where(eq(schema.eventSubscriptions.id, created.subscription.id));
    await svc.ingestSuiteEvents(db, [lead()]);
    await svc.deliverDue(db);
    expect(received).toHaveLength(0);
    expect((await svc.recentDeliveries(db, 1))[0]).toMatchObject({ status: "dead" });
  });

  it("keeps an operator's pause across the product switching every moment off and one back on", async () => {
    const ask = (types: ("corsac.document.completed" | "fennec.deal.stage_changed")[]) => svc.setAppSubscription(db, { app: "library", types, url, deliverySecret: subscriberDeliverySecret(FEED) });
    await ask(["corsac.document.completed"]);
    const [row] = await db.select().from(schema.eventSubscriptions);
    await svc.setSubscriptionEnabled(db, row!.id, false, null as unknown as string);
    expect(await ask(["corsac.document.completed", "fennec.deal.stage_changed"])).toEqual({ types: ["corsac.document.completed", "fennec.deal.stage_changed"], enabled: false });
    // Every moment off: the paused row stays, paused, with no types; it is not deleted for a later ask to remake.
    expect(await ask([])).toEqual({ types: [], enabled: false });
    expect(await db.select().from(schema.eventSubscriptions)).toMatchObject([{ id: row!.id, enabled: false, types: [] }]);
    // One back on: still the operator's paused row, nothing delivered.
    expect(await ask(["corsac.document.completed"])).toEqual({ types: ["corsac.document.completed"], enabled: false });
    expect(await db.select().from(schema.eventSubscriptions)).toMatchObject([{ id: row!.id, enabled: false }]);
    expect((await svc.ingestSuiteEvents(db, [signed()])).deliveries).toBe(0);
  });

  it("delivers nothing to a product's row with no types, even switched on: empty is never every type", async () => {
    await svc.setAppSubscription(db, { app: "library", types: ["corsac.document.completed"], url, deliverySecret: subscriberDeliverySecret(FEED) });
    const [row] = await db.select().from(schema.eventSubscriptions);
    await svc.setSubscriptionEnabled(db, row!.id, false, null as unknown as string);
    await svc.setAppSubscription(db, { app: "library", types: [], url, deliverySecret: subscriberDeliverySecret(FEED) });
    // The operator resumes it later: a row with no types still hears nothing.
    await svc.setSubscriptionEnabled(db, row!.id, true, null as unknown as string);
    expect((await svc.ingestSuiteEvents(db, [signed(), lead()])).deliveries).toBe(0);
  });

  it("removes a row the operator left on when the product asks for nothing", async () => {
    await svc.setAppSubscription(db, { app: "library", types: ["corsac.document.completed"], url, deliverySecret: subscriberDeliverySecret(FEED) });
    expect(await svc.setAppSubscription(db, { app: "library", types: [], url, deliverySecret: subscriberDeliverySecret(FEED) })).toEqual({ types: [], enabled: false });
    expect(await db.select().from(schema.eventSubscriptions)).toHaveLength(0);
  });
});
