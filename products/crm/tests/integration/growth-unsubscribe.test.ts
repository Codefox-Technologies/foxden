import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { contactAllowEmail, contactRefuseEmail } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

const SECRET = "growth-fennec-allow-integration-secret-000000";
process.env.GROWTH_FENNEC_SECRET = SECRET;
process.env.GROWTH_ORIGIN = "https://growth.test.invalid";
process.env.APP_ORIGIN = "https://crm.test.invalid";

type Json = Record<string, unknown>;
const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-02T10:00:00.000Z";
const T3 = "2026-12-03T10:00:00.000Z";

describe("an unsubscribe is lifted only by whoever may", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let ask: ReturnType<typeof askerOf>;
  let link: typeof import("@/app/api/unsubscribe/route").POST;
  let m: typeof import("@/modules/messaging/unsubscribe");
  let NextRequest: typeof import("next/server").NextRequest;
  let id: string;
  let email: string;
  let manager: string;
  const managerEmail = `tamsin-${Date.now().toString(36)}@codefox.test`;

  const stop = async (at: string, over: Json = {}) => {
    const said = await ask("growth", contactRefuseEmail, { contactId: id, email, reason: "unsubscribed", at, ...over } as never);
    return said.ok ? said.data : said;
  };
  const allow = async (at: string, over: Json = {}) => {
    const said = await ask("growth", contactAllowEmail, { email, at, liftedAt: T3, liftedBy: managerEmail, ...over } as never);
    return said.ok ? said.data : said;
  };
  const useLink = async () => {
    const res = await link(new NextRequest(`http://localhost/api/unsubscribe?t=${encodeURIComponent(m.unsubscribeToken(id))}`, { method: "POST" }));
    expect(res.status).toBe(200);
  };
  const contact = async () => (await db.select().from(s.contacts).where(orm.eq(s.contacts.id, id)))[0]!;
  const flag = async () => (await contact()).emailUnsubscribedAt;
  const audits = async () =>
    db.select().from(s.auditEvents).where(orm.eq(s.auditEvents.entityId, id)).orderBy(s.auditEvents.createdAt, s.auditEvents.id);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    orm = await import("drizzle-orm");
    ask = askerOf((await import("@/app/api/suite/call/route")).POST, "fennec", { growth: SECRET });
    ({ POST: link } = await import("@/app/api/unsubscribe/route"));
    m = await import("@/modules/messaging/unsubscribe");
    ({ NextRequest } = await import("next/server"));
    manager = newId("usr");
    await db.insert(s.users).values({ id: manager, email: managerEmail, name: "Tamsin", role: "admin" });
  });
  beforeEach(async () => {
    id = newId("cnt");
    email = `ana-${id.toLowerCase()}@fallow.test`;
    await db.insert(s.contacts).values({ id, firstName: "Ana", email, normalizedEmail: email });
  });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("clears the flag Growth's ask set, naming who took it back and when, and moves the contact's clock for the mirror", async () => {
    expect(await stop(T1)).toMatchObject({ found: true, changed: true });
    const before = (await contact()).updatedAt;
    expect(await allow(T1)).toEqual({ state: "allowed" });
    expect(await flag()).toBeNull();
    expect((await contact()).updatedAt.getTime()).toBeGreaterThan(before.getTime());
    expect((await audits()).at(-1)).toMatchObject({
      action: "contact.email_allowed_by_growth",
      actorUserId: manager,
      before: { by: "growth", reason: "unsubscribed" },
      after: { by: "growth", at: T1, liftedAt: T3, liftedBy: managerEmail },
    });
    // Asked twice, nothing more happens.
    expect(await allow(T1)).toEqual({ state: "allowed" });
    expect(await audits()).toHaveLength(2);
  });

  it("names nobody's account for the reader themselves or a person Fennec does not know", async () => {
    await stop(T1);
    await allow(T1, { liftedBy: null });
    expect((await audits()).at(-1)).toMatchObject({ actorUserId: null, after: { liftedBy: "the person themselves" } });
    await stop(T2);
    await allow(T2, { liftedBy: "stranger@else.test" });
    expect((await audits()).at(-1)).toMatchObject({ actorUserId: null, after: { liftedBy: "stranger@else.test" } });
  });

  it("keeps it for a later ask that came before the lift, and takes back all of them for the last", async () => {
    await stop(T1);
    expect(await stop(T2)).toMatchObject({ changed: false });
    // The same ask again is not a second one.
    await stop(T2);
    expect(await audits()).toHaveLength(2);
    expect(await allow(T1)).toEqual({ state: "kept" });
    expect(await flag()).not.toBeNull();
    expect(await allow(T2)).toEqual({ state: "allowed" });
  });

  it("a later ask after the lift sets it again, and the old lift asked once more leaves it", async () => {
    await stop(T1);
    await allow(T1);
    expect(await stop(T2)).toMatchObject({ changed: true });
    expect(await allow(T1)).toEqual({ state: "kept" });
    expect(await flag()).not.toBeNull();
  });

  it("keeps the person's own use of the link, whether it came first or after Growth's ask", async () => {
    await useLink();
    await stop(T1);
    expect(await allow(T1)).toEqual({ state: "kept" });
    await db.delete(s.auditEvents).where(orm.eq(s.auditEvents.entityId, id));
    await db.update(s.contacts).set({ emailUnsubscribedAt: null }).where(orm.eq(s.contacts.id, id));
    await stop(T1);
    const first = await flag();
    await useLink();
    await useLink();
    expect(await flag()).toEqual(first);
    expect((await audits()).filter((a) => a.action === "contact.unsubscribed")).toHaveLength(1);
    expect(await allow(T1)).toEqual({ state: "kept" });
  });

  it("keeps a flag nothing on record set, an older one with Growth's ask after it included", async () => {
    await db.update(s.contacts).set({ emailUnsubscribedAt: new Date("2026-06-01T00:00:00Z") }).where(orm.eq(s.contacts.id, id));
    expect(await allow(T1)).toEqual({ state: "kept" });
    await stop(T1);
    expect(await allow(T1)).toEqual({ state: "kept" });
  });

  it("lifts one whose record predates the address on it, and keeps one asked for another address they had", async () => {
    await stop(T1);
    await db.execute(orm.sql`UPDATE audit_events SET after = after - 'email' WHERE entity_id = ${id}`);
    expect(await allow(T1)).toEqual({ state: "allowed" });
    await stop(T1);
    email = `new-${email}`;
    await db.update(s.contacts).set({ email, normalizedEmail: email }).where(orm.eq(s.contacts.id, id));
    await stop(T2);
    expect(await allow(T2)).toEqual({ state: "kept" });
    expect(await allow(T2, { email: "nobody@else.test" })).toEqual({ state: "nobody" });
  });

  it("a manager lifts any of them on the page, unless they asked again since it was opened", async () => {
    await stop(T1, { reason: "complained" });
    const opened = new Date();
    expect(await m.emailStopOf(db, await contact())).toMatchObject({ link: false, setBy: { by: "growth", reason: "complained" } });
    await new Promise((r) => setTimeout(r, 20));
    await useLink();
    expect(await m.allowContactEmail(db, { contactId: id, seenAt: opened, actorUserId: manager })).toBe("newer");
    expect(await flag()).not.toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(await m.allowContactEmail(db, { contactId: id, seenAt: new Date(), actorUserId: manager })).toBe("allowed");
    expect(await flag()).toBeNull();
    expect((await audits()).at(-1)).toMatchObject({ action: "contact.email_allowed", actorUserId: manager, before: { link: true, by: "growth", reason: "complained" } });
    expect(await m.allowContactEmail(db, { contactId: id, seenAt: new Date(), actorUserId: manager })).toBe("clear");
  });
});
