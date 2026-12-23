import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-02T10:00:00.000Z";
const T3 = "2026-12-03T10:00:00.000Z";

describe("an unsubscribe outlives a deleted contact", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let m: typeof import("@/modules/messaging/unsubscribe");
  let growth: typeof import("@/modules/integrations/growth/service");
  let leads: typeof import("@/modules/leads/service");
  let service: typeof import("@/modules/contacts/service");
  let brandId: string;
  let email: string;
  const manager = newId("usr");

  const add = async (over: Record<string, unknown> = {}) =>
    (await db.transaction((tx) => leads.createInboundLead(tx, { firstName: "Ana", email, brandId, ...over } as never))).contactId;
  const contact = async (id: string) => (await db.select().from(s.contacts).where(orm.eq(s.contacts.id, id)))[0]!;
  const remove = async (id: string) => {
    const [lead] = await db.select().from(s.leads).where(orm.eq(s.leads.contactId, id));
    expect(await db.transaction((tx) => leads.deleteLead(tx, { leadId: lead!.id, actorUserId: manager }))).toEqual({ deletedContact: true });
  };
  const ask = (at: string, over: Record<string, unknown> = {}) => growth.unsubscribeForGrowth(db, { contactId: null, email, reason: "unsubscribed", at, ...over } as never);
  const takeBack = async (at: string) => (await growth.allowEmailForGrowth(db, { email, at, liftedAt: T3, liftedBy: null })).state;
  const kept = async () => (await db.select().from(s.keptUnsubscribes)).length;
  const asks = async (id: string) => (await db.select().from(s.auditEvents).where(orm.and(orm.eq(s.auditEvents.entityId, id), orm.eq(s.auditEvents.action, "contact.unsubscribed_by_growth"))));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    orm = await import("drizzle-orm");
    m = await import("@/modules/messaging/unsubscribe");
    growth = await import("@/modules/integrations/growth/service");
    leads = await import("@/modules/leads/service");
    service = await import("@/modules/contacts/service");
    const { defaultPipeline } = await import("@/modules/pipelines/service");
    brandId = (await defaultPipeline(db))!.brandId;
    await db.insert(s.users).values({ id: manager, email: `${manager}@codefox.test`, name: "Tamsin", role: "admin" });
  });
  beforeEach(async () => {
    await db.delete(s.keptUnsubscribes);
    email = `ana-${newId("x").toLowerCase()}@fallow.test`;
  });
  afterAll(async () => { await sql.end({ timeout: 5 }); });

  it("starts them unsubscribed since the same day, however they are added", async () => {
    const { commitImport } = await import("@/modules/capture/csv");
    const { buildWriteLayer } = await import("@/mcp/runtime");
    const byEmail = async () => (await db.select().from(s.contacts).where(orm.eq(s.contacts.normalizedEmail, email)))[0]!.id;
    const ways: Array<[string, () => Promise<string>]> = [
      ["a lead", () => add({ email: email.toUpperCase() })],
      ["a CSV file", async () => { await db.transaction((tx) => commitImport(tx, [["Ana", email]], ["firstName", "email"], manager)); return byEmail(); }],
      ["an agent", async () => { await buildWriteLayer({ userId: manager, role: "admin" }).createContact({ firstName: "Ana", email } as never); return byEmail(); }],
      ["their address filled in on a merge", async () => { const phone = `+2784${String(Date.now()).slice(-7)}`; const id = await add({ email: null, phone }); expect(await add({ phone })).toBe(id); return id; }],
      ["their address typed in later", async () => { const id = await add({ email: null }); await db.transaction((tx) => service.updateContact(tx, id, { email }, manager)); return id; }],
    ];
    for (const [way, bring] of ways) {
      email = `ana-${newId("x").toLowerCase()}@fallow.test`;
      const first = await add();
      await m.unsubscribeContact(db, first);
      const since = (await contact(first)).emailUnsubscribedAt;
      await remove(first);
      const again = await bring();
      expect(again, way).not.toBe(first);
      expect((await contact(again)).emailUnsubscribedAt, way).toEqual(since);
    }
  });

  it("keeps a code and not the address, and nothing of somebody who never said no", async () => {
    const id = await add();
    await ask(T1);
    await remove(id);
    const [row] = await db.select().from(s.keptUnsubscribes);
    expect(row).toMatchObject({ link: false, asked: [{ by: "growth", reason: "unsubscribed", at: T1 }] });
    expect(JSON.stringify(row)).not.toContain("fallow");
    email = `free-${email}`;
    await remove(await add());
    expect(await kept()).toBe(1);
    expect((await contact(await add())).emailUnsubscribedAt).toBeNull();
  });

  it("their own word stays theirs: Swift cannot take it back, a manager can, and then nothing is left", async () => {
    const first = await add();
    await m.unsubscribeContact(db, first);
    await ask(T1);
    await remove(first);
    expect(await takeBack(T1)).toBe("kept");
    const again = await add();
    expect(await m.emailStopOf(db, await contact(again))).toMatchObject({ link: true });
    expect(await takeBack(T1)).toBe("kept");
    expect(await m.allowContactEmail(db, { contactId: again, seenAt: new Date(Date.now() + 1000), actorUserId: manager })).toBe("allowed");
    await remove(again);
    expect(await kept()).toBe(0);
    expect((await contact(await add())).emailUnsubscribedAt).toBeNull();
  });

  it("Swift takes back its own on the person added again, and never one it asked later, also after a second deletion", async () => {
    await add().then(async (id) => { await ask(T1); await ask(T2); await remove(id); });
    await add().then(remove);
    const again = await add();
    expect(await m.emailStopOf(db, await contact(again))).toMatchObject({ link: false, setBy: { by: "growth", at: T1 } });
    expect(await takeBack(T1)).toBe("kept");
    expect(await takeBack(T2)).toBe("allowed");
    expect((await contact(again)).emailUnsubscribedAt).toBeNull();
  });

  it("Swift takes it back while nobody here has the address, unless it asked again meanwhile", async () => {
    await add().then(async (id) => { await ask(T1); await remove(id); });
    expect(await ask(T2)).toMatchObject({ found: false });
    await ask(T2);
    expect((await db.select().from(s.keptUnsubscribes))[0]!.asked).toHaveLength(2);
    expect(await takeBack(T1)).toBe("kept");
    expect(await takeBack(T2)).toBe("allowed");
    expect(await takeBack(T2)).toBe("nobody");
    expect((await contact(await add())).emailUnsubscribedAt).toBeNull();
  });

  it("a person Swift adds with the same no is told once", async () => {
    const { leadFromGrowthPerson } = await import("@/modules/integrations/growth/person-lead");
    await add().then(async (id) => { await ask(T1); await remove(id); });
    const made = await leadFromGrowthPerson(db, { personId: "ctc_1", personUrl: "https://growth.test.invalid/p/1", arrived: "Signed up", firstName: "Ana", lastName: null, email, company: null, note: null,
      staffEmail: `${manager}@codefox.test`, doNotMail: { reason: "unsubscribed", at: T1 } } as never);
    expect(await asks(made.contactId)).toHaveLength(1);
    expect(await takeBack(T1)).toBe("allowed");
  });

  it("an ask for another address they had, and a flag nobody is on record for, stay for a person to lift", async () => {
    const first = await add();
    await ask(T1);
    email = `new-${email}`;
    await db.transaction((tx) => service.updateContact(tx, first, { email }, manager));
    await remove(first);
    expect(await takeBack(T1)).toBe("kept");
    expect(await m.emailStopOf(db, await contact(await add()))).toMatchObject({ link: false });
    expect(await takeBack(T1)).toBe("kept");
    email = `old-${email}`;
    const old = await add();
    await db.update(s.contacts).set({ emailUnsubscribedAt: new Date("2026-06-01T00:00:00Z") }).where(orm.eq(s.contacts.id, old));
    await remove(old);
    await add();
    expect(await takeBack(T1)).toBe("kept");
  });

  it("does not loosen a no the person already has when the address is filled in", async () => {
    const gone = await add();
    await m.unsubscribeContact(db, gone);
    await remove(gone);
    const address = email;
    email = `second-${address}`;
    const other = await add();
    await ask(T1);
    const since = (await contact(other)).emailUnsubscribedAt;
    await db.transaction((tx) => service.updateContact(tx, other, { email: address }, manager));
    expect(await m.emailStopOf(db, await contact(other))).toMatchObject({ since, link: true });
  });
});
