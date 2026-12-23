import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { contactByNumber, leadFromCall } from "@codefox/shared/suite/fennec-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An unknown caller becomes a lead: "Add as a lead" asked by Cape's server against a stand-in for
 * Fennec's suite door. The lead carries the
 * call's number, the name typed and a link back to the call; the card then names the lead. Nothing is sent for a call
 * the person may not see, for a client whose link is off, or for a withheld number.
 */
const SECRET = vi.hoisted(() => {
  const secret = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.CAPE_FENNEC_SECRET = secret;
  process.env.FENNEC_ORIGIN = "http://127.0.0.1:9";
  return secret;
});

const { sql, db } = await import("@/lib/db/client");
const { env } = await import("@/lib/config/env");
const { callFixture } = await import("@/lib/test/calls");
const { configureVoicemail } = await import("@/lib/engine/voicemail");
const { listOffers } = await import("@/lib/agent/session");
const { putLink } = await import("@/lib/fennec/settings");
const { addCallAsLead, callFennecContact } = await import("@/lib/fennec/lead");

type Lead = { leadId: string; contactId: string; name: string };
const fake = { origin: "https://crm.test.invalid", leads: new Map<string, Lead>(), byCall: new Map<string, string>(), asked: [] as unknown[],
  lookups: 0, down: false, lookupDown: false };
beforeAll(() => {
  vi.stubGlobal("fetch", standInDoor("fennec", SECRET, [
    answers(contactByNumber, ({ e164 }) => {
      if (fake.lookupDown) return refuse("down", 503);
      fake.lookups++;
      const lead = fake.leads.get(e164);
      return { matches: lead ? [{ contactId: lead.contactId, name: lead.name, company: null, url: `${fake.origin}/contacts/${lead.contactId}`, ownerEmail: null,
        doNotCall: false, record: { kind: "lead" as const, id: lead.leadId, label: "Lead", stage: "New", ownerName: "Ada" } }] : [] };
    }),
    answers(leadFromCall, ask => {
      if (fake.down) return refuse("down", 503);
      fake.asked.push(ask);
      const earlier = fake.byCall.get(ask.callId);
      const lead = fake.leads.get(ask.e164) ?? { leadId: "ld_new", contactId: "ct_new", name: ask.name ?? ask.e164 };
      fake.leads.set(ask.e164, lead);
      fake.byCall.set(ask.callId, lead.leadId);
      return { leadId: lead.leadId, contactId: lead.contactId, url: `${fake.origin}/leads/${lead.leadId}`, created: !earlier };
    }),
  ]));
});
afterAll(() => vi.unstubAllGlobals());

const CALLER = "+27820000001";
const META = { ip: null, userAgent: null };
let f: Awaited<ReturnType<typeof callFixture>>;
let manager: { id: string; role: string; email: string };
const e = () => ({ ...env(), FENNEC_ORIGIN: fake.origin, CAPE_FENNEC_SECRET: SECRET, CAPE_CONSOLE_ORIGIN: "https://console.test.invalid" });
const link = (enabled: boolean) => db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled, orgId: "org_codefox_ai", userId: manager.id }));

beforeEach(async () => {
  f = await callFixture();
  configureVoicemail("https://calls.test.invalid");
  manager = { id: await f.user("ada@example.com", "Ada"), role: "admin", email: "ada@example.com" };
  await link(true);
  fake.leads.clear(); fake.byCall.clear(); fake.asked = []; fake.lookups = 0; fake.down = false; fake.lookupDown = false;
});

describe("Add as a lead", () => {
  it("sends the number, the name typed and a link back to the call, and the card then names the lead", async () => {
    const c = await f.customerCall("CA" + "1".repeat(32));
    const id = c.plan.interactionId;
    // Before: Fennec has nobody on the number, which is what offers the action.
    expect(await callFennecContact(f.tenantId, manager, id, { env: e() })).toEqual({ contact: { people: [] } });

    const added = await addCallAsLead(f.tenantId, manager, { interactionId: id, name: "Thandi Nkosi" }, META, { env: e() });
    expect(fake.asked).toEqual([{ callId: id, callUrl: `https://console.test.invalid/calls/${id}`, e164: CALLER, name: "Thandi Nkosi", staffEmail: "ada@example.com" }]);
    expect(added).toEqual({ ok: true, created: true, contact: { people: [{ name: "Thandi Nkosi", company: null, url: `${fake.origin}/leads/ld_new`,
      kind: "Lead", stage: "New", owner: "Ada", libraryUrl: null }] } });
    // The answer was asked for again, so the offer and the calls list name the lead without waiting on a poll.
    expect((await listOffers(f.tenantId))[0].contact?.people[0]).toMatchObject({ name: "Thandi Nkosi", url: `${fake.origin}/leads/ld_new` });
    expect(await callFennecContact(f.tenantId, manager, id, { env: e() })).toMatchObject({ contact: { people: [{ name: "Thandi Nkosi" }] } });
    // Logged by the call, never the number.
    const [log] = await sql`SELECT user_id, action, subject, detail FROM access_log WHERE action = 'call.fennec_lead'`;
    expect(log).toMatchObject({ user_id: manager.id, subject: `call:${id}`, detail: { clientId: "cli_calls", leadId: "ld_new", created: true } });
    expect(JSON.stringify(log)).not.toContain("27820000001");
  });

  it("a second press for the same call is the same lead, said as already there", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: e() });
    const again = await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: e() });
    expect(again).toMatchObject({ ok: true, created: false });
    expect(fake.asked).toHaveLength(2);
    expect(fake.asked[0]).toMatchObject({ name: null });
  });

  it("when Fennec does not answer the second ask in time, the card is the lead alone, by the number, on Cape's own Fennec origin", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    fake.lookupDown = true;
    const added = await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: e() });
    expect(added).toEqual({ ok: true, created: true, contact: { people: [{ name: "+27 82 000 0001", company: null, url: `${fake.origin}/leads/ld_new`,
      kind: null, stage: null, owner: null, libraryUrl: null }] } });
  });

  it("is refused, and Fennec never asked, for a call the person may not see", async () => {
    const c = await f.customerCall("CA" + "1".repeat(32));
    const id = c.plan.interactionId;
    // A waiting call rings for everyone who takes calls; once it is over, only the people who were on it (or lead the team) open it.
    await f.callStatus(c.callSid);
    const stranger = { id: await f.user("sam@example.com", "Sam"), role: "agent", email: "sam@example.com" };
    expect(await addCallAsLead(f.tenantId, stranger, { interactionId: id, name: "X" }, META, { env: e() })).toMatchObject({ ok: false, status: 404, code: "not_found" });
    expect(await callFennecContact(f.tenantId, stranger, id, { env: e() })).toBe("not_found");
    expect(await addCallAsLead("tnt_other", manager, { interactionId: id, name: "X" }, META, { env: e() })).toMatchObject({ ok: false, status: 404 });
    expect(fake.asked).toEqual([]);
    expect(fake.lookups).toBe(0);
  });

  it("a client whose Fennec link is off sends nothing, and neither does a Cape with no pair", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    await link(false);
    expect(await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: e() })).toMatchObject({ ok: false, status: 409, code: "fennec_link_off" });
    expect(await callFennecContact(f.tenantId, manager, id, { env: e() })).toEqual({ contact: null });
    await link(true);
    const alone = { ...e(), CAPE_FENNEC_SECRET: undefined };
    expect(await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: alone })).toMatchObject({ ok: false, status: 409, code: "fennec_link_off" });
    expect(await callFennecContact(f.tenantId, manager, id, { env: alone })).toEqual({ contact: null });
    expect(fake.asked).toEqual([]);
    expect(fake.lookups).toBe(0);
  });

  it("a withheld number has nothing to add the caller by", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    await sql`UPDATE caller_numbers SET number_class = 'withheld', e164 = NULL, number_key = NULL WHERE interaction_id = ${id}`;
    expect(await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: e() })).toMatchObject({ ok: false, status: 409, code: "number_withheld" });
    expect(await callFennecContact(f.tenantId, manager, id, { env: e() })).toEqual({ contact: null });
    expect(fake.asked).toEqual([]);
  });

  it("Fennec down: said plainly, nothing logged, and the caller stays not in Fennec", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    fake.down = true;
    expect(await addCallAsLead(f.tenantId, manager, { interactionId: id, name: null }, META, { env: e() })).toMatchObject({ ok: false, status: 502, code: "fennec_unreachable" });
    expect(await sql`SELECT 1 FROM access_log WHERE action = 'call.fennec_lead'`).toHaveLength(0);
  });
});
