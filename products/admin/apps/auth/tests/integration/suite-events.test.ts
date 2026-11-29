import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSuiteEvent, verifyEventDelivery } from "@codefox/shared/contracts/suite-events.ts";

/**
 * The suite event router against real Postgres and a real local receiver:
 * idempotent ingest, fan-out by type filter, a signed delivery the documented check accepts,
 * retry with backoff then success, a refusal that is final, and purge past retention.
 */
describe("suite event router", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let svc: typeof import("@/modules/suite-events/service");
  let server: Server;
  let url: string;
  let respond: number[] = [];
  const received: { headers: Record<string, unknown>; body: string }[] = [];
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  let seq = 0;
  const lead = () =>
    buildSuiteEvent({
      id: `evt_test_${Date.now()}_${seq++}`,
      type: "fennec.lead.created",
      orgId: null,
      subject: { leadId: "led_1" },
      data: { source: "web_form" },
    });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    svc = await import("@/modules/suite-events/service");
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.statusCode = respond.shift() ?? 200;
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`;
    await db.delete(schema.eventSubscriptions);
    await db.delete(schema.suiteEvents);
  });

  afterAll(async () => {
    server.close();
    await db.delete(schema.eventSubscriptions);
    await db.delete(schema.suiteEvents);
  });

  // The create path vets a public https URL; the loopback receiver is inserted the way the service would.
  async function subscribe(types: string[]) {
    const created = await svc.createSubscription(db, {
      name: "agent",
      url: "https://agent.example.com/hook",
      types,
      secret: "a-secret-of-sufficient-length",
      actorIdentityId: null as unknown as string,
      lookup,
    });
    await db.update(schema.eventSubscriptions).set({ url }).where(
      (await import("drizzle-orm")).eq(schema.eventSubscriptions.id, created.subscription.id),
    );
    return created;
  }

  it("decodes the latest received timestamp for a populated console summary", async () => {
    const before = new Date();
    await svc.ingestSuiteEvents(db, [lead()]);
    const summary = await svc.receivedLastDay(db);
    const fennec = summary.find((row) => row.product === "fennec")!;
    expect(fennec.count).toBeGreaterThan(0);
    expect(fennec.last).toBeInstanceOf(Date);
    expect(fennec.last!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(() => fennec.last!.toISOString()).not.toThrow();
    expect(summary.find((row) => row.product === "arctic")).toMatchObject({ count: 0, last: null });
    await db.delete(schema.suiteEvents);
  });

  it("refuses a private address and a non-https URL when subscribing", async () => {
    await expect(
      svc.createSubscription(db, { name: "x", url: "https://10.0.0.5/h", actorIdentityId: "x", lookup: async () => [{ address: "10.0.0.5", family: 4 }] }),
    ).rejects.toMatchObject({ code: "bad_url" });
    await expect(
      svc.createSubscription(db, { name: "x", url: "http://agent.example.com/h", actorIdentityId: "x", lookup }),
    ).rejects.toMatchObject({ code: "bad_url" });
    await expect(
      svc.createSubscription(db, { name: "x", url: "https://agent.example.com/h", types: ["nope.event"], actorIdentityId: "x", lookup }),
    ).rejects.toMatchObject({ code: "bad_types" });
  });

  it("stores the secret encrypted, ingests idempotently, delivers signed, and skips other types", async () => {
    await db.delete(schema.eventSubscriptions);
    const { subscription } = await subscribe(["fennec.lead.created"]);
    const [row] = await sql`select secret_encrypted from event_subscriptions where id = ${subscription.id}`;
    expect(String(row!.secret_encrypted)).not.toContain("a-secret-of-sufficient-length");

    const e = lead();
    const first = await svc.ingestSuiteEvents(db, [e]);
    const again = await svc.ingestSuiteEvents(db, [e]);
    expect(first).toMatchObject({ inserted: 1, deliveries: 1 });
    expect(again).toMatchObject({ inserted: 0, duplicates: 1, deliveries: 0 });

    const other = buildSuiteEvent({
      id: `evt_test_other_${seq++}`, type: "corsac.document.completed", orgId: null,
      subject: { documentId: "doc_1" }, data: { recipientCount: 2 },
    });
    expect((await svc.ingestSuiteEvents(db, [other])).deliveries).toBe(0);

    received.length = 0;
    const out = await svc.deliverDue(db, { allowPrivate: true });
    expect(out).toEqual({ attempted: 1, delivered: 1 });
    expect(received).toHaveLength(1);
    const got = received[0]!;
    expect(
      verifyEventDelivery({
        rawBody: got.body,
        secret: "a-secret-of-sufficient-length",
        headers: { timestamp: got.headers["x-codefox-timestamp"] as string, signature: got.headers["x-codefox-signature"] as string },
      }),
    ).toEqual({ ok: true });
    expect(JSON.parse(got.body).id).toBe(e.id);
    expect((await svc.recentDeliveries(db, 10))[0]).toMatchObject({ status: "delivered", attempts: 1 });
  });

  it("retries a 500 with backoff, then delivers; a 400 is final", async () => {
    await db.delete(schema.eventSubscriptions);
    await subscribe([]);
    respond = [500];
    await svc.ingestSuiteEvents(db, [lead()]);
    let clock = new Date();
    const r1 = await svc.deliverDue(db, { allowPrivate: true, now: () => clock });
    expect(r1).toEqual({ attempted: 1, delivered: 0 });
    // Not due again straight away.
    expect(await svc.deliverDue(db, { allowPrivate: true, now: () => clock })).toEqual({ attempted: 0, delivered: 0 });
    clock = new Date(clock.getTime() + 3 * 60_000);
    expect(await svc.deliverDue(db, { allowPrivate: true, now: () => clock })).toEqual({ attempted: 1, delivered: 1 });

    respond = [400];
    await svc.ingestSuiteEvents(db, [lead()]);
    clock = new Date(clock.getTime() + 1000);
    await svc.deliverDue(db, { allowPrivate: true, now: () => clock });
    expect((await svc.recentDeliveries(db, 1))[0]).toMatchObject({ status: "dead", lastStatus: 400 });
  });

  it("refuses to deliver to a private address without the test seam, and says dead", async () => {
    await db.delete(schema.eventSubscriptions);
    await subscribe([]);
    await svc.ingestSuiteEvents(db, [lead()]);
    await svc.deliverDue(db, { lookup: async () => [{ address: "127.0.0.1", family: 4 }] });
    expect((await svc.recentDeliveries(db, 1))[0]).toMatchObject({ status: "dead", lastStatus: null });
  });

  it("purges events past retention along with their delivery rows", async () => {
    const n = await svc.purgeSuiteEvents(db, new Date(Date.now() + 8 * 86_400_000));
    expect(n).toBeGreaterThan(0);
    expect(await svc.recentDeliveries(db, 10)).toHaveLength(0);
  });

  it("holds no content columns", async () => {
    const cols = (await sql`select column_name from information_schema.columns where table_name = 'event_deliveries'`) as unknown as { column_name: string }[];
    for (const bad of ["payload", "body", "response", "event"]) expect(cols.map((c) => c.column_name)).not.toContain(bad);
  });
});
