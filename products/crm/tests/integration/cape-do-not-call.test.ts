import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { contactByNumber, contactRefuseCalls } from "@codefox/shared/suite/fennec-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

const SECRET = "cape-fennec-dnc-integration-secret-00000000";
process.env.CAPE_FENNEC_SECRET = SECRET;
process.env.APP_ORIGIN = "https://crm.test.invalid";

/** CloudTalk, faked: nothing leaves the test, and what it was asked to ring is kept. */
const cloudtalk = vi.hoisted(() => ({ rang: [] as string[] }));
vi.mock("@/modules/calls/cloudtalk", async (original) => ({
  ...(await original<typeof import("@/modules/calls/cloudtalk")>()),
  cloudtalkBasicAuth: () => "Basic test",
  makeCall: async ({ calleeNumber }: { calleeNumber: string }) => { cloudtalk.rang.push(calleeNumber); return { status: "ok" }; },
}));

type Json = Record<string, unknown>;

describe("Cape's do-not-call reaches Fennec", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let ask: ReturnType<typeof askerOf>;
  let blocked: typeof import("@/modules/calls/blocked-numbers");
  let calls: typeof import("@/modules/calls/click-to-call");
  let service: typeof import("@/modules/contacts/service");
  let search: typeof import("@/modules/search/repository");

  let hugo: string;
  const base = Date.now() % 10_000_000;
  let n = 0;
  const number = () => `+2782${String(base + ++n).padStart(7, "0").slice(-7)}`;
  const refusalId = () => `sup_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const refuse = async (body: Json) => {
    const said = await ask("cape", contactRefuseCalls, { source: "tenant-block", reason: "Asked by email", ...body } as never);
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };
  const lookup = async (e164: string) => {
    const said = await ask("cape", contactByNumber, { e164 });
    if (!said.ok) throw new Error(JSON.stringify(said));
    return said.data;
  };
  const person = async (over: Json) => {
    const id = newId("cnt");
    await db.insert(schema.contacts).values({ id, firstName: "Thandi", lastName: `Nkosi ${id}`, ...over });
    return id;
  };
  const read = async (id: string) => (await db.select().from(schema.contacts).where(orm.eq(schema.contacts.id, id)))[0]!;
  const state = async (id: string) => blocked.dialState(db, await read(id));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    ask = askerOf((await import("@/app/api/suite/call/route")).POST, "fennec", { cape: SECRET });
    blocked = await import("@/modules/calls/blocked-numbers");
    calls = await import("@/modules/calls/click-to-call");
    service = await import("@/modules/contacts/service");
    search = await import("@/modules/search/repository");
    hugo = newId("usr");
    await db.insert(schema.users).values({ id: hugo, email: `${hugo}@codefox.test`, name: "Hugo", role: "member" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("marks the people whose own mobile or direct line it is, archived ones too, with why in the audit", async () => {
    const e164 = number();
    const mobile = await person({ phone: e164, normalizedPhone: e164, archivedAt: new Date() });
    const direct = await person({ directPhone: `00${e164.slice(1, 5)} ${e164.slice(5)}` });
    // The same last eight digits in another country is somebody else.
    const stranger = await person({ directPhone: `+44${e164.slice(3)}` });
    const id = refusalId();
    expect(await refuse({ refusalId: id, e164 })).toEqual({ marked: 2 });
    expect([(await read(mobile)).doNotCall, (await read(direct)).doNotCall, (await read(stranger)).doNotCall]).toEqual([true, true, false]);
    const audit = await db.select().from(schema.auditEvents)
      .where(orm.and(orm.eq(schema.auditEvents.action, "contact.do_not_call"), orm.eq(schema.auditEvents.entityId, direct)));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: null, after: { doNotCall: true, by: "cape", source: "tenant-block", reason: "Asked by email", refusalId: id } });
  });

  it("refuses a switchboard for everyone on it and marks none of them: their own mobiles still ring", async () => {
    const hq = number(), own = number();
    const one = await person({ hqPhone: hq, phone: own, normalizedPhone: own });
    const two = await person({ hqPhone: hq });
    expect(await refuse({ refusalId: refusalId(), e164: hq })).toEqual({ marked: 0 });
    expect(await state(one)).toEqual({ doNotCall: false, flaggedBy: null, switchboardRefused: true, refusedFor: { person: [], switchboard: [] }, notFor: [], phone: own, directPhone: null, hqPhone: null });
    expect(calls.callableNumbers(await read(two), await blocked.blockedNumbers(db, [hq]))).toEqual([]);
    expect(await calls.startCall(db, { actorUserId: hugo, contactId: two, field: "hqPhone" })).toEqual({ ok: false, reason: "do_not_call" });
    expect(await calls.startCall(db, { actorUserId: hugo, contactId: one, field: "phone" })).not.toMatchObject({ reason: "do_not_call" });
    expect(await lookup(hq)).toMatchObject({ doNotCall: true, matches: [{ doNotCall: false }, { doNotCall: false }] });

    await db.transaction((tx) => service.allowSwitchboard(tx, one, hugo));
    expect((await state(two)).hqPhone).toBe(hq);
    expect((await lookup(hq)).doNotCall).toBe(false);
  });

  it("holds for somebody added with the number later, until a person here allows calls again", async () => {
    const e164 = number();
    await refuse({ refusalId: refusalId(), e164 });
    const later = await person({ phone: e164, normalizedPhone: e164 });
    expect(await state(later)).toMatchObject({ doNotCall: true, phone: null });
    const found = (await search.searchRecords(db, `Nkosi ${later}`)).people.find((p) => p.id === later);
    expect(found?.doNotCall).toBe(true);
    await db.transaction((tx) => service.updateContact(tx, later, { doNotCall: false }, hugo));
    expect(await state(later)).toMatchObject({ doNotCall: false, phone: e164 });
  });

  it("acts on a refusal once: a repeat never marks again somebody allowed since, and a new refusal does", async () => {
    const e164 = number();
    const id = refusalId();
    const contact = await person({ phone: e164, normalizedPhone: e164 });
    const both = await Promise.all([refuse({ refusalId: id, e164 }), refuse({ refusalId: id, e164 })]);
    expect(both.map((r) => r.marked).sort()).toEqual([0, 1]);
    await db.transaction((tx) => service.updateContact(tx, contact, { doNotCall: false }, hugo));
    expect(await refuse({ refusalId: id, e164 })).toEqual({ marked: 0 });
    expect(await state(contact)).toMatchObject({ doNotCall: false, phone: e164 });
    expect((await lookup(e164)).doNotCall).toBe(false);
    expect(await refuse({ refusalId: refusalId(), e164 })).toEqual({ marked: 1 });
    expect((await state(contact)).phone).toBeNull();
  });

  it("tells Cape's lookup about a marked person past the five it is shown", async () => {
    const hq = number();
    for (let i = 0; i < 6; i++) await person({ firstName: `A${i}`, hqPhone: hq });
    const sixth = await person({ firstName: "Zed", hqPhone: hq, doNotCall: true });
    const answer = await lookup(hq);
    expect(answer.doNotCall).toBe(true);
    expect(answer.matches).toHaveLength(5);
    expect(answer.matches.map((m) => m.contactId)).toContain(sixth);
  });

  describe("a no said about one of Cape's clients", () => {
    const acme = { id: "cli_acme", name: "Acme" };
    const wrapUp = async (contactId: string, externalNumber: string, over: Json = {}) => {
      const { processCapeEvent } = await import("@/modules/capture/cape-call");
      const id = `int_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const at = new Date().toISOString();
      const event = { v: 1, source: "cape", type: "call.completed", orgId: "org_test", emittedAt: at, id, direction: "outbound", externalNumber, line: null, agentEmail: null,
        fennecContactId: contactId, startedAt: at, answeredAt: at, endedAt: at, ringSec: 1, talkSec: 30, holdSec: 0, result: "answered",
        disposition: { code: "do_not_call", label: "Do not call", category: "do_not_contact" }, note: null, campaign: null, recording: null, ...over };
      await db.transaction((tx) => processCapeEvent(tx, event));
      return id;
    };
    const audits = (action: string, entityId: string) => db.select().from(schema.auditEvents)
      .where(orm.and(orm.eq(schema.auditEvents.action, action), orm.eq(schema.auditEvents.entityId, entityId)));
    const ringOwnLine = async (contactId: string) => {
      const { features } = await import("@/config/env");
      await db.update(schema.users).set({ cloudtalkAgentId: "1" }).where(orm.eq(schema.users.id, hugo));
      const on = vi.spyOn(features, "cloudtalkCall").mockReturnValue(true);
      cloudtalk.rang.length = 0;
      try { return { result: await calls.startCall(db, { actorUserId: hugo, contactId }), rang: [...cloudtalk.rang] }; } finally { on.mockRestore(); }
    };

    it("stops that client on every line of theirs and nobody else, and marks no one", async () => {
      const [mobile, direct] = [number(), number()];
      const id = await person({ phone: mobile, normalizedPhone: mobile, directPhone: direct });
      const refusal = refusalId();
      expect(await refuse({ refusalId: refusal, e164: mobile, client: acme })).toEqual({ marked: 0 });
      expect((await read(id)).doNotCall).toBe(false);
      for (const line of [mobile, direct]) expect(await lookup(line)).toMatchObject({ doNotCall: false, matches: [{ doNotCall: false }], refusedClients: ["cli_acme"] });
      expect(await audits("contact.refused_for_client", id)).toHaveLength(1);
      expect(await audits("phone_number.refused_for_client", refusal)).toHaveLength(1);
    });

    it("the company's own line still rings them, and the record names the client", async () => {
      const mobile = number();
      const id = await person({ phone: mobile, normalizedPhone: mobile });
      await refuse({ refusalId: refusalId(), e164: mobile, client: acme });
      expect(await state(id)).toMatchObject({ doNotCall: false, notFor: ["Acme"], phone: mobile });
      expect(await ringOwnLine(id)).toEqual({ result: { ok: true, dialled: { field: "phone", number: mobile } }, rang: [mobile] });
      expect(await lookup(mobile)).toMatchObject({ doNotCall: false, refusedClients: ["cli_acme"] });
      expect((await search.searchRecords(db, `Nkosi ${id}`)).people[0]).toMatchObject({ doNotCall: false, refusedForClients: ["Acme"] });
      const { crm } = await import("@/mcp/runtime");
      expect(await crm.getContact(id)).toMatchObject({ refusedForClients: ["Acme"] });
    });

    it("with one client on the server Cape names none, and nothing rings them", async () => {
      const mobile = number();
      const id = await person({ phone: mobile, normalizedPhone: mobile });
      await refuse({ refusalId: refusalId(), e164: mobile, source: "objection" });
      expect(await state(id)).toMatchObject({ doNotCall: true, notFor: [], phone: null });
      expect(await ringOwnLine(id)).toEqual({ result: { ok: false, reason: "do_not_call" }, rang: [] });
      expect((await lookup(mobile)).doNotCall).toBe(true);
    });

    it("holds for somebody added with the number later, and on a switchboard only for the switchboard", async () => {
      const [mobile, hq, own] = [number(), number(), number()];
      await refuse({ refusalId: refusalId(), e164: mobile, client: acme });
      const later = await person({ phone: mobile, normalizedPhone: mobile });
      expect((await state(later)).notFor).toEqual(["Acme"]);
      expect((await lookup(mobile)).refusedClients).toEqual(["cli_acme"]);
      await refuse({ refusalId: refusalId(), e164: hq, client: acme });
      const colleague = await person({ phone: own, normalizedPhone: own, hqPhone: hq });
      expect((await state(colleague)).refusedFor).toEqual({ person: [], switchboard: ["Acme"] });
      expect([(await lookup(hq)).refusedClients, (await lookup(own)).refusedClients]).toEqual([["cli_acme"], []]);
      await db.transaction((tx) => service.allowSwitchboard(tx, colleague, hugo));
      expect((await lookup(hq)).refusedClients).toEqual([]);
    });

    it("ends when a person here allows calls again, and a repeat of the same refusal does not bring it back", async () => {
      const mobile = number();
      const id = await person({ phone: mobile, normalizedPhone: mobile });
      const body = { refusalId: refusalId(), e164: mobile, client: acme };
      await refuse(body);
      await db.transaction((tx) => service.updateContact(tx, id, { doNotCall: false }, hugo));
      expect((await lookup(mobile)).refusedClients).toEqual([]);
      expect((await audits("contact.client_calls_allowed", id))[0]).toMatchObject({ actorUserId: hugo });
      await refuse(body);
      expect((await lookup(mobile)).refusedClients).toEqual([]);
    });

    it("never undoes a no to the whole company, nor hides behind one", async () => {
      const mobile = number();
      const id = await person({ phone: mobile, normalizedPhone: mobile });
      await refuse({ refusalId: refusalId(), e164: mobile });
      await refuse({ refusalId: refusalId(), e164: mobile, client: acme });
      expect(await lookup(mobile)).toMatchObject({ doNotCall: true, refusedClients: ["cli_acme"] });
      expect((await read(id)).doNotCall).toBe(true);
    });

    it("an older Cape names no client: the refusal is everybody's, as it was", async () => {
      const mobile = number();
      const id = await person({ phone: mobile, normalizedPhone: mobile });
      expect(await refuse({ refusalId: refusalId(), e164: mobile, source: "objection" })).toEqual({ marked: 1 });
      expect((await read(id)).doNotCall).toBe(true);
      const own = number();
      const called = await person({ phone: own, normalizedPhone: own });
      const call = await wrapUp(called, own);
      expect((await read(called)).doNotCall).toBe(true);
      expect(await audits("contact.do_not_call", called)).toMatchObject([{ actorUserId: null, after: { doNotCall: true, by: "cape", source: "objection", callId: call } }]);
    });

    it("a call's wrap-up is that client's too: the person rung on their switchboard is refused on their own lines", async () => {
      const [mobile, hq] = [number(), number()];
      const id = await person({ phone: mobile, normalizedPhone: mobile, hqPhone: hq });
      await wrapUp(id, hq, { refusedClient: acme });
      expect((await read(id)).doNotCall).toBe(false);
      expect(await lookup(mobile)).toMatchObject({ doNotCall: false, refusedClients: ["cli_acme"] });
      expect(await audits("contact.refused_for_client", id)).toHaveLength(1);
    });
  });

  describe("a deleted lead", () => {
    const gone = async (over: Json) => {
      const id = await person(over);
      const [brand] = await db.select().from(schema.brands).limit(1);
      const leadId = newId("led");
      await db.insert(schema.leads).values({ id: leadId, contactId: id, brandId: brand!.id, source: "manual" } as never);
      return { id, remove: async () => {
        const leads = await import("@/modules/leads/service");
        expect(await db.transaction((tx) => leads.deleteLead(tx, { leadId, actorUserId: hugo }))).toEqual({ deletedContact: true });
      } };
    };

    it("leaves its person's no behind as their own numbers, not their switchboard, so adding them again rings nobody", async () => {
      const [mobile, direct, hq] = [number(), number(), number()];
      const { remove } = await gone({ phone: mobile, normalizedPhone: mobile, directPhone: direct, hqPhone: hq, doNotCall: true });
      await remove();
      const again = await person({ phone: mobile, normalizedPhone: mobile });
      expect(await state(again)).toMatchObject({ doNotCall: true, phone: null });
      expect(await calls.startCall(db, { actorUserId: hugo, contactId: again })).toEqual({ ok: false, reason: "do_not_call" });
      expect([(await lookup(mobile)).doNotCall, (await lookup(direct)).doNotCall, (await lookup(hq)).doNotCall]).toEqual([true, true, false]);
    });

    it("keeps a no to one client as that client's, and nothing of somebody who refused nobody", async () => {
      const [refused, free, hq] = [number(), number(), number()];
      const one = await gone({ phone: refused, normalizedPhone: refused, hqPhone: hq });
      const { refuseForClient } = blocked;
      await refuseForClient(db, { refusalId: `call:${one.id}`, client: { id: "cli_acme", name: "Acme" }, about: { contactId: one.id }, why: {} });
      await one.remove();
      expect(await lookup(refused)).toMatchObject({ matches: [], doNotCall: false, refusedClients: ["cli_acme"] });
      await (await gone({ phone: free, normalizedPhone: free })).remove();
      expect(await lookup(free)).toMatchObject({ doNotCall: false, refusedClients: [] });
    });
  });
});
