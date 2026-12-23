import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

const SECRET = "fennec-feed-secret-0123456789abcdef-01";
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";

describe("Fennec's tasks, for Today", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let today: typeof import("@codefox/shared/contracts/today.ts");
  let admin: ReturnType<typeof import("@codefox/shared/testing/suite-door.ts").adminAsks>;
  let messages: typeof import("@codefox/shared/suite/admin-messages.ts");
  let ada: string, sam: string, gone: string;

  const HOUR = 3_600_000;
  const user = async (name: string, over: Record<string, unknown> = {}) => {
    const id = newId("usr");
    await db.insert(schema.users).values({ id, email: `${id}@today.test`.toLowerCase(), name, role: "member", ...over });
    return id;
  };
  const task = async (ownerId: string | null, dueAt: Date | null, over: Record<string, unknown> = {}) => {
    const id = newId("tsk");
    await db.insert(schema.tasks).values({ id, title: `Task ${id}`, ownerId, dueAt, ...over });
    return id;
  };
  const ask = (person: string, zone = "UTC", secret = SECRET) => admin(messages.todayRead, { user: person, zone }, secret);
  const tick = async (what: import("@codefox/shared/contracts/today.ts").TodayTick) => today.readTodayDoneAnswer(await admin(messages.todayTick, what));
  const actionsOn = async (id: string) =>
    (await db.select({ action: schema.auditEvents.action, by: schema.auditEvents.actorUserId }).from(schema.auditEvents).where(and(eq(schema.auditEvents.entityType, "task"), eq(schema.auditEvents.entityId, id)))).map((one) => `${one.action} ${one.by}`).sort();
  const read = async (person: string, zone?: string) => today.readTodayAnswer(await (await ask(person, zone)).json())!;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    today = await import("@codefox/shared/contracts/today.ts");
    messages = await import("@codefox/shared/suite/admin-messages.ts");
    admin = (await import("@codefox/shared/testing/suite-door.ts")).adminAsks((await import("@/app/api/suite/call/route")).POST, "fennec", SECRET);
    [ada, sam, gone] = [await user("Ada"), await user("Sam"), await user("Gone", { disabledAt: new Date() })];
  });
  afterAll(async () => { await sql.end(); });

  it("refuses a request Admin did not sign", async () => {
    expect((await ask(ada, "UTC", "another-secret-0123456789abcdef-01234")).status).toBe(401);
  });

  it("answers a person's own open tasks due by today, and nobody else's", async () => {
    const old = new Date(Date.now() - 48 * HOUR);
    const mine = await task(ada, old);
    await task(sam, old);
    await task(null, old);
    await task(ada, null);
    await task(ada, new Date(Date.now() + 72 * HOUR));
    await task(ada, old, { completedAt: new Date() });
    await task(ada, old, { dismissedAt: new Date() });
    await task(gone, old);
    expect((await read(ada)).items).toMatchObject([{ id: mine, kind: "task", overdue: true, href: `/tasks/${mine}` }]);
    expect((await read(gone)).items).toEqual([]);
    expect((await read("usr_nobody")).items).toEqual([]);
  });

  it("follows the day of the zone sent", async () => {
    const eve = await user("Eve");
    // Kiritimati's day is the first to end anywhere: what is due in its last minute is on it, what is due just
    // after is not.
    const { end } = today.dayIn("Pacific/Kiritimati", new Date());
    const last = await task(eve, new Date(end.getTime() - 1000));
    const next = await task(eve, new Date(end.getTime() + 1000));
    expect((await read(eve, "Pacific/Kiritimati")).items.map((i) => i.id)).toEqual([last]);
    // Pago Pago is 25 hours behind: its own day ends an hour later and holds both, but for the hour (10:00 to
    // 11:00 UTC) in which Kiritimati has begun its next day and Pago Pago has not: neither is due there yet.
    const inPago = end.getTime() + 1000 < today.dayIn("Pacific/Pago_Pago", new Date()).end.getTime();
    expect((await read(eve, "Pacific/Pago_Pago")).items.map((i) => i.id)).toEqual(inPago ? [last, next] : []);
  });

  it("names the call, the agreed item or the room question a task was made from, as Cape, Arctic and Library name it", async () => {
    const kim = await user("Kim");
    const due = new Date(Date.now() - HOUR);
    const [stage] = await db.select().from(schema.pipelineStages).limit(1);
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Dana", lastName: "Reyes" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId, ownerId: kim, title: "Renewal", status: "open" });
    const callId = newId("cal");
    await db.insert(schema.calls).values({ id: callId, provider: "cape", providerCallId: `int_${callId}`, direction: "inbound", startedAt: due } as never);

    const call = await task(kim, due, { callId });
    const pressed = await task(kim, due, { dealId, contactId, title: "Reworded since" });
    const arrived = await task(kim, due, { dealId, contactId, title: "Send the deck.", body: 'Action item from meeting "Kickoff"\nNotes: https://meet.example.com/m/kickoff-abc' });
    const plain = await task(kim, due, { dealId, contactId, title: "Send the deck." });
    const asked = await task(kim, due, { title: "Data room question from Sam", body: '"Where are the backups?"\n\nReply to sam@northwind.test.\nRef dr-ab12-qcd34.' });
    const meeting = (payload: Record<string, unknown>) =>
      db.insert(schema.activities).values({ id: newId("act"), kind: "meeting", subjectType: "deal", subjectId: dealId, dealId, title: "Meeting", payload: { source: "recall", ...payload } });
    await meeting({ recallMeetingId: "m_new", itemTasks: { "0123456789ab": pressed } });
    await meeting({ recallMeetingId: "m_old", recallUrl: "https://meet.example.com/m/kickoff-abc", actionItemsTasked: true });

    const of = new Map((await read(kim)).items.map((i) => [i.id, i.of]));
    expect(of.get(call)).toBe(today.callSubject(`int_${callId}`));
    expect(of.get(pressed)).toBe(today.agreedSubject("m_new", "0123456789ab"));
    // The hash Arctic gives the same words (products/arctic/lib/today.test.ts holds it to this one).
    expect(of.get(arrived)).toBe(today.agreedSubject("m_old", "da00cdb9e550"));
    expect(of.get(asked)).toBe(today.roomQuestionSubject("dr-ab12-qcd34"));
    expect(of.get(plain)).toBeUndefined();
  });

  it("ticks a person's own task off as its button does, once, and takes it back", async () => {
    const [ivy, ray] = [await user("Ivy"), await user("Ray")];
    const id = await task(ivy, new Date(Date.now() - HOUR));
    expect((await read(ivy)).items[0]).toMatchObject({ id, can: ["done"] });
    expect(await tick({ user: ray, id, done: true })).toBe("gone");
    expect(await tick({ user: gone, id, done: true })).toBe("gone");
    expect(await tick({ user: ivy, id: "tsk_none", done: true })).toBe("gone");
    expect(await tick({ user: ivy, id, done: true })).toMatchObject({ changed: [id] });
    expect(await tick({ user: ivy, id, done: true })).toMatchObject({ changed: [] });
    expect((await read(ivy)).items).toEqual([]);
    expect(await actionsOn(id)).toEqual([`task.completed ${ivy}`]);
    expect(await tick({ user: ivy, id, done: false })).toMatchObject({ changed: [id] });
    expect((await read(ivy)).items).toHaveLength(1);
    expect(await actionsOn(id)).toEqual([`task.completed ${ivy}`, `task.reopened ${ivy}`]);
    await db.update(schema.tasks).set({ dismissedAt: new Date() }).where(eq(schema.tasks.id, id));
    expect(await tick({ user: ivy, id, done: true })).toBe("gone");
  });

  it("ticks what a person has from an agreed item by its shared name, whenever it is due, and nobody else's", async () => {
    const [lee, mo] = [await user("Lee"), await user("Mo")];
    const [stage] = await db.select().from(schema.pipelineStages).limit(1);
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Rae", lastName: "Kim" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId, ownerId: lee, title: "Renewal", status: "open" });
    const later = new Date(Date.now() + 72 * HOUR);
    const [mine, theirs, other] = [await task(lee, later, { dealId }), await task(mo, later, { dealId }), await task(lee, later, { dealId })];
    await db.insert(schema.activities).values({ id: newId("act"), kind: "meeting", subjectType: "deal", subjectId: dealId, dealId, title: "Meeting",
      payload: { source: "recall", recallMeetingId: "m_shared", itemTasks: { "0123456789ab": mine, "0123456789ac": theirs, "0123456789ad": other } } });
    const of = (key: string) => today.agreedSubject("m_shared", key);
    expect(await tick({ user: lee, of: of("0123456789ac"), done: true })).toMatchObject({ changed: [] });
    expect(await tick({ user: lee, of: of("0123456789ab"), done: true })).toEqual({ changed: [mine], of: of("0123456789ab") });
    expect(await tick({ user: lee, of: of("0123456789ab"), done: true })).toMatchObject({ changed: [] });
    // The other way round: the task ticked by its id says what it shares.
    expect(await tick({ user: lee, id: other, done: true })).toEqual({ changed: [other], of: of("0123456789ad") });
    expect(await actionsOn(theirs)).toEqual([]);
  });
});
