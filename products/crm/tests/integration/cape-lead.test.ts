import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contactByNumber, leadFromCall } from "@codefox/shared/suite/fennec-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

const SECRET = "cape-fennec-lead-integration-secret-00000000";
process.env.CAPE_FENNEC_SECRET = SECRET;
process.env.APP_ORIGIN = "https://crm.test.invalid";

type Json = Record<string, unknown>;

describe("Cape adds a call as a lead", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let ask: ReturnType<typeof askerOf>;

  let hugo: string;
  const stamp = Date.now().toString(36);
  let n = 0;
  const number = () => `+2782${String(Date.now() % 100000).padStart(5, "0")}${String(++n).padStart(2, "0")}`;

  const press = async (over: Json = {}) => {
    const callId = (over.callId as string | undefined) ?? `int_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const said = await ask("cape", leadFromCall, { callId, callUrl: `https://calls.test.invalid/calls/${callId}`, e164: number(), name: "Thandi Nkosi", staffEmail: "agent@calls.test", ...over });
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    ask = askerOf((await import("@/app/api/suite/call/route")).POST, "fennec", { cape: SECRET });

    hugo = newId("usr");
    await db.insert(schema.users).values({ id: hugo, email: `hugo-cape-${stamp}@codefox.test`, name: "Hugo", role: "member" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("opens a lead on the number, with a trace back to the call and an audit row", async () => {
    const callId = `int_${stamp.padEnd(16, "0").slice(0, 16)}`;
    const e164 = number();
    const body = await press({ callId, e164 });
    expect(body).toMatchObject({ created: true, url: `https://crm.test.invalid/leads/${body.leadId}` });
    const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, body.leadId as string));
    expect(row).toMatchObject({ source: "manual", sourceDetail: "cape-call", ownerId: null });
    const [person] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, body.contactId as string));
    expect(person).toMatchObject({ firstName: "Thandi", lastName: "Nkosi", normalizedPhone: e164 });
    const trace = (await db.select().from(schema.activities).where(eq(schema.activities.contactId, body.contactId as string)))
      .find((a) => (a.payload as Json | null)?.callId === callId);
    expect(trace).toMatchObject({ kind: "system", title: "From a Cape call",
      payload: { source: "cape", leadId: body.leadId, callId, url: `https://calls.test.invalid/calls/${callId}` } });
    const audit = await db.select().from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "lead.from_cape"), eq(schema.auditEvents.entityId, body.leadId as string)));
    expect(audit).toHaveLength(1);
  });

  it("names a lead nobody named by its number", async () => {
    const e164 = number();
    const body = await press({ e164, name: null });
    const [person] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, body.contactId as string));
    expect(person).toMatchObject({ firstName: e164, lastName: "", normalizedPhone: e164 });
  });

  it("answers the same lead on a second press for the same call, and writes nothing twice", async () => {
    const callId = `int_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const e164 = number();
    const first = await press({ callId, e164 });
    const [second, third] = await Promise.all([press({ callId, e164 }), press({ callId, e164 })]);
    for (const again of [second, third]) expect(again).toEqual({ ...first, created: false });
    expect(await db.select().from(schema.leads).where(eq(schema.leads.contactId, first.contactId as string))).toHaveLength(1);
    const traces = (await db.select().from(schema.activities).where(eq(schema.activities.contactId, first.contactId as string)))
      .filter((a) => (a.payload as Json | null)?.callId === callId);
    expect(traces).toHaveLength(1);
  });

  it("attaches to the person already here on that number, never a second contact", async () => {
    const e164 = number();
    const contactId = newId("ct");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Existing", lastName: "Person", phone: e164, normalizedPhone: e164 });
    const body = await press({ e164, name: "Somebody Else" });
    expect(body.contactId).toBe(contactId);
    expect(await db.select().from(schema.contacts).where(eq(schema.contacts.normalizedPhone, e164))).toHaveLength(1);
  });

  it("folds a second call from someone with a lead still being worked onto that lead", async () => {
    const e164 = number();
    const first = await press({ e164 });
    const second = await press({ e164 });
    expect(second).toMatchObject({ leadId: first.leadId, created: false });
  });

  it("gives the lead to the presser when they may open Fennec, else to nobody, and the audit names them either way", async () => {
    const owned = await press({ staffEmail: `hugo-cape-${stamp}@codefox.test` });
    const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, owned.leadId as string));
    expect(row!.ownerId).toBe(hugo);
    const [audit] = await db.select().from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "lead.from_cape"), eq(schema.auditEvents.entityId, owned.leadId as string)));
    expect(audit!.actorUserId).toBe(hugo);

    const stranger = await press({ staffEmail: "nobody@elsewhere.test" });
    const [other] = await db.select().from(schema.leads).where(eq(schema.leads.id, stranger.leadId as string));
    expect(other!.ownerId).toBeNull();

    const off = newId("usr");
    await db.insert(schema.users).values({ id: off, email: `off-cape-${stamp}@codefox.test`, name: "Off", role: "member", disabledAt: new Date() });
    const switchedOff = await press({ staffEmail: `off-cape-${stamp}@codefox.test` });
    const [theirs] = await db.select().from(schema.leads).where(eq(schema.leads.id, switchedOff.leadId as string));
    expect(theirs!.ownerId).toBeNull();
    for (const [made, email] of [[stranger, "nobody@elsewhere.test"], [switchedOff, `off-cape-${stamp}@codefox.test`]] as const) {
      const [row] = await db.select().from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.action, "lead.from_cape"), eq(schema.auditEvents.entityId, made.leadId as string)));
      expect(row).toMatchObject({ actorUserId: null, after: { addedBy: email } });
    }
  });

  it("is who Cape's lookup then finds on the number: the lead, to open", async () => {
    const e164 = number();
    const made = await press({ e164, name: "Lulu Look" });
    const said = await ask("cape", contactByNumber, { e164 });
    if (!said.ok) throw new Error(JSON.stringify(said));
    const body = said.data;
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0]).toMatchObject({ contactId: made.contactId, name: "Lulu Look", doNotCall: false,
      record: { kind: "lead", id: made.leadId } });
  });
});
