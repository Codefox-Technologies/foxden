import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/**
 * A data provider's "do not call" stops calls until somebody who can manage Fennec allows them; the same
 * flag must never come back by itself afterwards.
 */
const lusha = vi.hoisted(() => ({ phone: "", doNotCall: true }));
vi.mock("@/modules/integrations/lusha/client", async (original) => ({
  ...(await original<typeof import("@/modules/integrations/lusha/client")>()),
  enrichPerson: async () => ({ ok: true, creditsCharged: 1, contact: { firstName: "Thandi", lastName: "Nkosi", phones: [{ number: lusha.phone, type: "mobile", doNotCall: lusha.doNotCall }], emails: [] } }),
}));

describe("a data provider's do-not-call flag", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let blocked: typeof import("@/modules/calls/blocked-numbers");
  let calls: typeof import("@/modules/calls/click-to-call");
  let service: typeof import("@/modules/contacts/service");
  let enrich: typeof import("@/modules/integrations/lusha/service").enrichContact;
  const rep = newId("usr"), manager = newId("usr");
  const base = Date.now() % 1_000_000;
  let n = 0;
  const number = () => `+27831${String(base * 10 + ++n).padStart(6, "0").slice(-6)}`;
  const person = async (over: Record<string, unknown> = {}) => {
    const id = newId("cnt");
    await db.insert(schema.contacts).values({ id, firstName: "Thandi", lastName: id, email: `${id}@example.test`, normalizedEmail: `${id}@example.test`, ...over });
    return id;
  };
  const read = async (id: string) => (await db.select().from(schema.contacts).where(orm.eq(schema.contacts.id, id)))[0]!;
  const flagged = (id: string) => enrich({ contactId: id, actorUserId: rep });
  const allow = (id: string, by: string) => db.transaction((tx) => service.updateContact(tx, id, { doNotCall: false }, by));
  const ring = (id: string) => calls.startCall(db, { actorUserId: rep, contactId: id });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    blocked = await import("@/modules/calls/blocked-numbers");
    calls = await import("@/modules/calls/click-to-call");
    service = await import("@/modules/contacts/service");
    ({ enrichContact: enrich } = await import("@/modules/integrations/lusha/service"));
    await db.insert(schema.users).values([{ id: rep, email: `${rep}@codefox.test`, name: "Rep", role: "member" }, { id: manager, email: `${manager}@codefox.test`, name: "Manager", role: "admin" }]);
  });
  beforeEach(() => { lusha.phone = number(); lusha.doNotCall = true; });
  afterAll(async () => { await sql.end({ timeout: 5 }); });

  it("stops calls, says whose flag it is, and an ordinary user cannot lift it", async () => {
    const id = await person();
    expect(await flagged(id)).toMatchObject({ ok: true, doNotCall: true });
    expect(await blocked.dialState(db, await read(id))).toMatchObject({ doNotCall: true, flaggedBy: "Lusha", phone: null });
    await expect(allow(id, rep)).rejects.toThrow(/can manage Fennec/);
    expect((await read(id)).doNotCall).toBe(true);
    expect(await ring(id)).toEqual({ ok: false, reason: "do_not_call" });
  });

  it("a manager lifts it, that is recorded, and a later look-up does not bring it back", async () => {
    const id = await person();
    await flagged(id);
    await allow(id, manager);
    const audit = await db.select().from(schema.auditEvents).where(orm.and(orm.eq(schema.auditEvents.action, "contact.provider_flag_allowed"), orm.eq(schema.auditEvents.entityId, id)));
    expect(audit).toMatchObject([{ actorUserId: manager, after: { provider: "Lusha", number: lusha.phone } }]);
    expect(await flagged(id)).toMatchObject({ ok: true, doNotCall: false });
    expect(await ring(id)).not.toMatchObject({ reason: "do_not_call" });
    // Another number of theirs is another flag.
    lusha.phone = number();
    expect(await flagged(id)).toMatchObject({ doNotCall: true });
    expect(await ring(id)).toMatchObject({ reason: "do_not_call" });
  });

  it("a rep still lifts what a rep set, until a provider flags the same person too", async () => {
    const id = await person({ phone: lusha.phone, normalizedPhone: lusha.phone, doNotCall: true });
    await allow(id, rep);
    expect((await read(id)).doNotCall).toBe(false);
    await db.transaction((tx) => service.updateContact(tx, id, { doNotCall: true }, rep));
    await flagged(id);
    await expect(allow(id, rep)).rejects.toThrow(/can manage Fennec/);
  });

  it("holds through a deleted record: the person added again needs a manager too", async () => {
    // Lusha flagged a mobile that is not the one on the record.
    const own = number();
    const id = await person({ phone: own, normalizedPhone: own });
    await flagged(id);
    await db.transaction(async (tx) => { await blocked.keepRefusals(tx, id, rep); await tx.delete(schema.contacts).where(orm.eq(schema.contacts.id, id)); });
    const again = await person({ phone: own, normalizedPhone: own });
    expect(await ring(again)).toMatchObject({ reason: "do_not_call" });
    await expect(allow(again, rep)).rejects.toThrow(/can manage Fennec/);
    await allow(again, manager);
    expect(await ring(again)).not.toMatchObject({ reason: "do_not_call" });
  });

  it("an imported or captured person is flagged the same way, and one a manager allowed is not flagged again", async () => {
    const { createLeadFromLusha } = await import("@/modules/integrations/lusha/prospecting");
    const { captureFromLinkedin } = await import("@/modules/integrations/lusha/capture");
    const { defaultPipeline } = await import("@/modules/pipelines/service");
    const { provenanceOf } = await import("@/modules/integrations/lusha/source");
    const pipeline = (await defaultPipeline(db))!;
    const found = { firstName: "Thandi", lastName: "Nkosi", phones: [{ number: lusha.phone, type: "mobile", doNotCall: true }], emails: [] };
    const bring = () => createLeadFromLusha(found, { pipeline, leadSource: null as never, sourceDetail: "test", sources: provenanceOf(found, { endpoint: "prospecting_enrich", creditsCharged: 1 }), actorUserId: rep });
    const { contactId } = await bring();
    await expect(allow(contactId, rep)).rejects.toThrow(/can manage Fennec/);
    await allow(contactId, manager);
    await bring();
    expect((await read(contactId)).doNotCall).toBe(false);

    const profile = { url: `https://www.linkedin.com/in/thandi-${base}`, name: "Thandi Dlamini", phone: number(), doNotCall: true, providers: ["lusha"], actorUserId: rep };
    const captured = await captureFromLinkedin(profile);
    if (!captured.ok) throw new Error(captured.reason);
    await expect(allow(captured.contactId, rep)).rejects.toThrow(/can manage Fennec/);
    await allow(captured.contactId, manager);
    expect(await captureFromLinkedin(profile)).toMatchObject({ alreadyExisted: true, doNotCall: false });
    expect((await read(captured.contactId)).doNotCall).toBe(false);
  });

  it("the migration keeps the flags Lusha raised before it, on people still marked, and allows nobody", async () => {
    const { readFileSync } = await import("node:fs");
    const file = readFileSync("src/db/migrations/0236_provider_call_flags.sql", "utf8");
    const backfill = file.slice(file.indexOf("INSERT INTO"));
    const [still, lifted] = [number(), number()];
    const note = (id: string) => db.insert(schema.activities).values({ id: newId("act"), kind: "system", subjectType: "contact", subjectId: id, title: "Enriched",
      payload: { lusha: { points: [{ field: "phone", type: "mobile", doNotCall: true }] } } });
    const a = await person({ phone: still, normalizedPhone: still, doNotCall: true }), b = await person({ phone: lifted, normalizedPhone: lifted });
    await note(a); await note(b);
    await db.transaction(async (tx) => {
      await tx.delete(schema.providerCallFlags);
      await tx.execute(orm.sql.raw(backfill));
    });
    expect(await blocked.flaggedBy(db, [still], a)).toBe("Lusha");
    expect(await blocked.flaggedBy(db, [lifted], b)).toBeNull();
  });
});
