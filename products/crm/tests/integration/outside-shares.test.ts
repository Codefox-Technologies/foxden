import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("partner access, for Admin's Shared outside page", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let outside: typeof import("@/modules/partners/outside-shares");
  let portal: typeof import("@/modules/portal/auth");
  let orm: typeof import("drizzle-orm");

  const ids = { brand: newId("br"), staff: newId("usr"), live: newId("prt"), ended: newId("prt"), off: newId("prt") };
  const contacts = [newId("ct"), newId("ct"), newId("ct")];
  const people = { one: newId("pu"), two: newId("pu"), gone: newId("pu"), ended: newId("pu"), off: newId("pu") };
  const by = { email: `${ids.staff.toLowerCase()}@test.local`, name: "Olu Owner" };
  const mine = async () => (await outside.readOutsideShares(db, 2_000)).entries.filter((entry) => Object.values(ids).includes(entry.id));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    outside = await import("@/modules/partners/outside-shares");
    portal = await import("@/modules/portal/auth");
    orm = await import("drizzle-orm");
    await db.insert(schema.brands).values({ id: ids.brand, name: "Outside Test", slug: ids.brand });
    await db.insert(schema.users).values({ id: ids.staff, email: by.email, name: "Olu Owner", role: "admin" });
    await db.insert(schema.contacts).values(contacts.map((id) => ({ id, firstName: "Partner", lastName: id })));
    await db.insert(schema.partners).values([
      { id: ids.live, contactId: contacts[0]!, brandId: ids.brand, name: "Harbour Advisors", status: "active", kind: "referral" },
      { id: ids.ended, contactId: contacts[1]!, brandId: ids.brand, name: "Ended Partner", status: "ended", kind: "referral" },
      { id: ids.off, contactId: contacts[2]!, brandId: ids.brand, name: "Everybody Off", status: "active", kind: "referral" },
    ]);
    const person = (id: string, partnerId: string, over: Partial<typeof schema.partnerUsers.$inferInsert> = {}) =>
      ({ id, partnerId, email: `${id}@partner.test`, name: "Grace Guest", passwordHash: "not-a-real-hash", ...over });
    await db.insert(schema.partnerUsers).values([
      person(people.one, ids.live, { lastLoginAt: new Date("2026-12-10T09:00:00Z") }),
      person(people.two, ids.live, { passwordHash: null, inviteTokenHash: `invite-${people.two}`, inviteExpiresAt: new Date(Date.now() + 86_400_000) }),
      person(people.gone, ids.live, { disabledAt: new Date("2026-11-01T00:00:00Z") }),
      person(people.ended, ids.ended),
      person(people.off, ids.off, { disabledAt: new Date("2026-11-01T00:00:00Z") }),
    ]);
  });

  afterAll(async () => {
    const { inArray, eq } = orm;
    await db.delete(schema.auditEvents).where(inArray(schema.auditEvents.entityId, Object.values(people)));
    await db.delete(schema.partnerUsers).where(inArray(schema.partnerUsers.id, Object.values(people)));
    await db.delete(schema.partners).where(inArray(schema.partners.id, [ids.live, ids.ended, ids.off]));
    await db.delete(schema.contacts).where(inArray(schema.contacts.id, contacts));
    await db.delete(schema.users).where(eq(schema.users.id, ids.staff));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  it("lists a partner whose people can sign in, and nobody's name, address or invitation", async () => {
    const all = await mine();
    expect(all).toMatchObject([{ id: ids.live, kind: "partner_access", title: "Harbour Advisors", sharedBy: null, people: 2, until: null, lastOpenedAt: "2026-12-10T09:00:00.000Z", manage: `/partners/${ids.live}` }]);
    const sent = JSON.stringify(all);
    for (const secret of ["partner.test", "Grace", "invite-", "not-a-real-hash"]) expect(sent).not.toContain(secret);
  });

  it("stops every person of that partner, signs them out, and logs each once under the Owner", async () => {
    const { eq, inArray } = orm;
    const token = await portal.createPartnerSession(db, people.one);
    expect(await portal.validatePartnerSession(db, token)).not.toBeNull();

    expect(await outside.stopOutsideShare(db, { v: 1, app: "fennec", kind: "partner_access", id: ids.live, by })).toBe("stopped");
    expect(await portal.validatePartnerSession(db, token)).toBeNull();
    expect(await db.select({ id: schema.partnerSessions.id }).from(schema.partnerSessions).where(eq(schema.partnerSessions.partnerUserId, people.one))).toEqual([]);
    // A second press, a partner with nobody left, one it does not know and a kind that is not Fennec's:
    // nothing more.
    expect(await outside.stopOutsideShare(db, { v: 1, app: "fennec", kind: "partner_access", id: ids.live, by })).toBe("already");
    expect(await outside.stopOutsideShare(db, { v: 1, app: "fennec", kind: "partner_access", id: ids.off, by })).toBe("already");
    expect(await outside.stopOutsideShare(db, { v: 1, app: "fennec", kind: "partner_access", id: "prt_nobody", by })).toBe("already");
    expect(await outside.stopOutsideShare(db, { v: 1, app: "fennec", kind: "room", id: ids.ended, by })).toBe("refused");

    const logged = await db.select({ actor: schema.auditEvents.actorUserId, action: schema.auditEvents.action, entityId: schema.auditEvents.entityId }).from(schema.auditEvents).where(inArray(schema.auditEvents.entityId, Object.values(people)));
    expect(logged.map((row) => `${row.action} ${row.entityId} ${row.actor}`).sort()).toEqual([people.one, people.two].map((id) => `portal.access_revoked ${id} ${ids.staff}`).sort());
    const [partner] = await db.select({ status: schema.partners.status }).from(schema.partners).where(eq(schema.partners.id, ids.live));
    expect(partner!.status).toBe("active");
    const [other] = await db.select({ disabledAt: schema.partnerUsers.disabledAt }).from(schema.partnerUsers).where(eq(schema.partnerUsers.id, people.ended));
    expect(other!.disabledAt).toBeNull();
    expect(await mine()).toEqual([]);
  });
});
