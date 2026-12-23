import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

const SECRET = "cape-fennec-contacts-integration-secret-000000";
process.env.CAPE_FENNEC_SECRET = SECRET;
process.env.CAPE_ORIGIN = "https://calls.test.invalid";
process.env.APP_ORIGIN = "https://crm.test.invalid";

type Json = Record<string, unknown>;

describe("one to-do", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let capture: typeof import("@/modules/capture/service");
  let agreed: typeof import("@/modules/meetings/agreed");

  const stamp = Date.now().toString(36);
  let n = 0;
  const number = () => `+2783${String(Date.now() % 100000).padStart(5, "0")}${String(++n).padStart(2, "0")}`;
  const address = (who: string) => `${who}-${stamp}@one-todo.test`;
  let owner: string, colleague: string;

  const person = async (who: string, over: Json = {}) => {
    const id = newId("cnt");
    await db.insert(schema.contacts).values({ id, firstName: who, lastName: "Test", email: address(who), normalizedEmail: address(who), ...over });
    return id;
  };
  const deal = async (contactId: string) => {
    const [stage] = await db.select().from(schema.pipelineStages).limit(1);
    const id = newId("dl");
    await db.insert(schema.deals).values({ id, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId, ownerId: owner, title: `One to-do ${stamp}`, status: "open" });
    return id;
  };
  const tasksOf = (contactId: string) => db.select().from(schema.tasks).where(eq(schema.tasks.contactId, contactId));
  const missed = (provider: "cape" | "cloudtalk", e164: string) =>
    db.transaction((tx) => capture.processCloudtalkCall(tx, { callId: `${provider}-${crypto.randomUUID()}`, event: "missed", direction: "inbound", externalNumber: e164,
      startedAt: new Date().toISOString(), talkTimeSec: 0 } as never, { provider }));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    capture = await import("@/modules/capture/service");
    agreed = await import("@/modules/meetings/agreed");
    owner = newId("usr");
    colleague = newId("usr");
    await db.insert(schema.users).values([
      { id: owner, email: address("owner"), name: "Olwethu Owner", role: "member" },
      { id: colleague, email: address("sam"), name: "Sam Colleague", role: "member" },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("raises no task for a missed call Cape recorded, tells its owner once, and keeps the rescue for CloudTalk", async () => {
    const e164 = number();
    const caller = await person("caller", { phone: e164, normalizedPhone: e164 });
    await deal(caller);
    await missed("cape", e164);
    await missed("cape", e164);
    expect(await tasksOf(caller)).toHaveLength(0);
    const pushes = (await db.select().from(schema.jobOutbox).where(eq(schema.jobOutbox.kind, "call.missed_push")))
      .filter((j) => (j.payload as Json).contactId === caller);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.payload).toMatchObject({ ownerId: owner, waitingIn: "cape" });

    const other = number();
    const rung = await person("rung", { phone: other, normalizedPhone: other });
    await missed("cloudtalk", other);
    expect(await tasksOf(rung)).toHaveLength(1);
  });

  it("copies no action item into a task, and makes one task from one item when a person asks", async () => {
    const client = await person("client");
    const dealId = await deal(client);
    const meetingId = `mtg_${stamp}`;
    const meeting = {
      meetingId, title: "Renewal", startedAt: new Date().toISOString(), durationSec: 1800, organizerEmail: address("owner"),
      attendees: [
        { email: address("client"), name: "Client Test", external: true },
        { email: address("sam"), name: "Sam Colleague", external: false },
      ],
      summary: { tldr: "Agreed next steps.", decisions: [], actionItems: [{ text: "Send the revised quote", owner: "Sam" }, { text: "Share the fleet list", owner: "Client Test" }] },
    };
    await db.insert(schema.webhookDeliveries).values({ id: newId("whd"), source: "recall", idempotencyKey: `recall:${meetingId}`, payload: meeting, status: "processed" });
    const parsed = (await import("@/modules/capture/arctic-webhook")).normalizeArcticMeeting(meeting);
    await db.transaction((tx) => capture.processRecallMeeting(tx, parsed));
    expect(await tasksOf(client)).toHaveLength(0);

    // Arctic is not connected here, so the deal shows the items as they arrived.
    const [shown] = await agreed.meetingsAgreed(db, { dealId });
    expect(shown).toMatchObject({ meetingId, source: "received" });
    const [ours, theirs] = shown!.items;
    expect(ours).toMatchObject({ text: "Send the revised quote", theirs: false, colleague: { id: colleague }, task: null, taskedOnArrival: false });
    expect(theirs).toMatchObject({ text: "Share the fleet list", theirs: true, colleague: null });

    const press = () => agreed.taskFromMeetingItem(db, { on: { dealId }, meetingId, key: ours!.key, actorUserId: owner });
    const first = await press();
    expect(first).toMatchObject({ ok: true, created: true });
    const [again, both] = await Promise.all([press(), press()]);
    for (const r of [again, both]) expect(r).toEqual({ ...first, created: false });
    const made = await tasksOf(client);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ title: "Send the revised quote", ownerId: colleague, dealId, createdBy: owner });

    expect(await agreed.taskFromMeetingItem(db, { on: { dealId }, meetingId, key: theirs!.key, actorUserId: owner })).toEqual({ ok: false, error: "theirs" });
    // The notes arriving again (Arctic sends a meeting twice) keep the task noted, and make none.
    await db.transaction((tx) => capture.processRecallMeeting(tx, parsed));
    expect(await tasksOf(client)).toHaveLength(1);
    expect((await agreed.meetingsAgreed(db, { dealId }))[0]!.items[0]!.task).toEqual({ id: made[0]!.id, done: false });
  });
});
