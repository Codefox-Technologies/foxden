import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plan 06 P3 (stage 9): who Fennec has on a number — asked by Cape's server against a fake Fennec that verifies the
 * shared timestamped signature and answers with the shared schema. One match names the caller, two are a picker, none
 * leaves the number; a slow or absent Fennec never holds a call up, and the last answer is kept for the screens. A
 * contact Fennec marks do-not-call blocks Cape's next dial (D24).
 */
const SECRET = vi.hoisted(() => {
  const secret = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.CAPE_FENNEC_SECRET = secret;
  process.env.FENNEC_ORIGIN = "http://127.0.0.1:9";
  return secret;
});

const { sql, db } = await import("@/lib/db/client");
const { env } = await import("@/lib/config/env");
const { verifyContactLookup, contactLookupRequestSchema, CONTACT_LOOKUP_PATH } = await import("@codefox/shared/contracts/contact-lookup.ts");
const { callFixture } = await import("@/lib/test/calls");
const { configureVoicemail } = await import("@/lib/engine/voicemail");
const { configureOutbound, dialDecision } = await import("@/lib/engine/outbound");
const { listOffers } = await import("@/lib/agent/session");
const { listCalls } = await import("@/lib/calls/query");
const { putLink } = await import("@/lib/fennec/settings");
const { lookUpRingingCallers, matchesFor, beforeDial } = await import("@/lib/fennec/lookup");
const { exportCalls } = await import("@/lib/fennec/deliver");
const { knownCustomers } = await import("@/lib/test/outbound");
const { TEST_RATES } = await import("@/lib/test/db");

type Person = { contactId: string; name: string; company: string | null; companyId?: string | null; doNotCall?: boolean;
  record?: { kind: "deal" | "lead" | "contact"; id: string; label: string; stage: string | null; ownerName: string | null } };
const fake = { server: null as Server | null, origin: "", people: new Map<string, Person[]>(), asked: [] as string[], delayMs: 0, down: false, bad: 0,
  hostileUrl: false };
beforeAll(async () => {
  fake.server = createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      if (fake.down) { res.writeHead(503).end(); return; }
      const headers = new Headers(Object.entries(req.headers).map(([k, v]): [string, string] => [k, String(v)]));
      const ok = req.url === CONTACT_LOOKUP_PATH && verifyContactLookup({ rawBody: raw, headers, secret: SECRET }).ok;
      const body = ok ? contactLookupRequestSchema.safeParse(JSON.parse(raw)) : null;
      if (!body?.success) { fake.bad++; res.writeHead(401).end(); return; }
      fake.asked.push(body.data.e164);
      const matches = (fake.people.get(body.data.e164) ?? []).map(p => ({ contactId: p.contactId, name: p.name, company: p.company, companyId: p.companyId,
        url: fake.hostileUrl ? "javascript:alert(1)" : `${fake.origin}/contacts/${p.contactId}`, ownerEmail: "hugo@codefox.ai", doNotCall: p.doNotCall ?? false,
        ...(p.record ? { record: p.record } : {}) }));
      setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ matches })), fake.delayMs);
    });
  });
  await new Promise<void>(resolve => fake.server!.listen(0, "127.0.0.1", resolve));
  const address = fake.server!.address();
  fake.origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(async () => { await new Promise(resolve => fake.server?.close(resolve)); });

const CALLER = "+27820000001";
let f: Awaited<ReturnType<typeof callFixture>>;
let ADMIN: string;
const e = () => ({ ...env(), FENNEC_ORIGIN: fake.origin, CAPE_FENNEC_SECRET: SECRET });

beforeEach(async () => {
  f = await callFixture();
  configureVoicemail("https://calls.test.invalid");
  ADMIN = await f.user("admin@example.com", "Admin");
  await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled: true, orgId: "org_codefox_ai", userId: ADMIN }));
  fake.people.clear(); fake.asked = []; fake.delayMs = 0; fake.down = false; fake.bad = 0; fake.hostileUrl = false;
});
afterEach(() => configureOutbound({ on: false, selfDialE164: null }));

describe("the ringing card", () => {
  it("one match names the caller, the lead it opens, its stage and owner (and only those reach the console)", async () => {
    vi.stubEnv("LIBRARY_ORIGIN", "https://library.test.invalid");
    fake.people.set(CALLER, [{ contactId: "ct_jane", name: "Jane Mokoena", company: "Acme Logistics", companyId: "co_acme",
      record: { kind: "lead", id: "ld_jane", label: "Lead", stage: "Contacted", ownerName: "Hugo" } }]);
    const c = await f.customerCall("CA" + "1".repeat(32));
    expect((await listOffers(f.tenantId))[0]).toMatchObject({ interactionId: c.plan.interactionId, contact: null }); // not asked yet
    expect(await lookUpRingingCallers({ env: e() })).toBe(1);
    const [offer] = await listOffers(f.tenantId);
    // Bastian: the link opens the lead's page, built on Cape's own Fennec origin.
    expect(offer.contact).toEqual({ people: [{ name: "Jane Mokoena", company: "Acme Logistics", url: `${fake.origin}/leads/ld_jane`,
      kind: "Lead", stage: "Contacted", owner: "Hugo", libraryUrl: "https://library.test.invalid/clients/co_acme" }] });
    vi.unstubAllEnvs();
    // Asked once: the next pass finds the answer fresh.
    expect(await lookUpRingingCallers({ env: e() })).toBe(0);
    expect(fake.asked).toEqual([CALLER]);
    // Logged by the number's key, never the number.
    const [log] = await sql`SELECT user_id, app, action, subject, detail FROM access_log WHERE action = 'fennec.lookup'`;
    expect(log).toMatchObject({ user_id: null, app: "fennec", detail: { clientId: "cli_calls", outcome: "matches:1" } });
    expect(String(log.subject)).toMatch(/^number:[0-9a-f]{32}$/);
    expect(JSON.stringify(log)).not.toContain("27820000001");
  });

  it("two matches are a picker, never a guess; none says the caller is not in Fennec", async () => {
    fake.people.set(CALLER, [{ contactId: "ct_a", name: "Ann Dube", company: "Acme" }, { contactId: "ct_b", name: "Ben Dube", company: "Acme" }]);
    await f.customerCall("CA" + "1".repeat(32));
    await lookUpRingingCallers({ env: e() });
    expect((await listOffers(f.tenantId))[0].contact?.people.map(p => p.name)).toEqual(["Ann Dube", "Ben Dube"]);
    await sql`DELETE FROM contact_matches`;
    fake.people.clear();
    await lookUpRingingCallers({ env: e() });
    expect((await listOffers(f.tenantId))[0].contact).toEqual({ people: [] });
  });

  it("Fennec down: the offer shows the number alone, as before, never \"not in Fennec\"", async () => {
    fake.people.set(CALLER, [{ contactId: "ct_jane", name: "Jane Mokoena", company: null }]);
    fake.down = true;
    const c = await f.customerCall("CA" + "1".repeat(32));
    expect(await lookUpRingingCallers({ env: e() })).toBe(1);
    expect((await listOffers(f.tenantId))[0]).toMatchObject({ interactionId: c.plan.interactionId, callerNumber: "+27 82 000 0001", contact: null });
  });

  it("a slow Fennec times out at 800 ms: the offer is untouched and shows the number; asked again a minute later at most", async () => {
    fake.people.set(CALLER, [{ contactId: "ct_jane", name: "Jane Mokoena", company: null }]);
    fake.delayMs = 1500;
    const c = await f.customerCall("CA" + "1".repeat(32));
    const started = Date.now();
    await lookUpRingingCallers({ env: e() });
    expect(Date.now() - started).toBeLessThan(1400);
    const [offer] = await listOffers(f.tenantId);
    expect(offer).toMatchObject({ interactionId: c.plan.interactionId, callerNumber: "+27 82 000 0001", contact: null });
    expect(await lookUpRingingCallers({ env: e() })).toBe(0);
  });

  it("a link on Fennec's answer that leaves Fennec's origin is never drawn", async () => {
    fake.people.set(CALLER, [{ contactId: "ct_x", name: "X", company: null }]);
    fake.hostileUrl = true;
    expect(await matchesFor({ tenantId: f.tenantId, clientId: "cli_calls", e164: CALLER }, { env: e() }))
      .toEqual([expect.objectContaining({ url: `${fake.origin}/contacts/ct_x` })]);
    // With a record, the link is the record's page on Cape's own origin, whatever the answer's url said.
    fake.people.set(CALLER, [{ contactId: "ct_x", name: "X", company: null, record: { kind: "deal", id: "dl_x", label: "Opportunity", stage: null, ownerName: null } }]);
    expect(await matchesFor({ tenantId: f.tenantId, clientId: "cli_calls", e164: CALLER }, { env: e(), force: true, maxAgeMs: 0 }))
      .toEqual([expect.objectContaining({ url: `${fake.origin}/deals/dl_x`, record: expect.objectContaining({ kind: "deal", id: "dl_x" }) })]);
  });
});

describe("the calls list and Fennec being down", () => {
  it("the calls list reads the last answer, never Fennec per row — and keeps showing it while Fennec is down", async () => {
    fake.people.set(CALLER, [{ contactId: "ct_jane", name: "Jane Mokoena", company: "Acme Logistics" }]);
    await f.customerCall("CA" + "1".repeat(32));
    await lookUpRingingCallers({ env: e() });
    fake.down = true;
    const asked = fake.asked.length;
    const calls = await listCalls({ id: ADMIN, role: "admin" });
    expect(calls[0].contact?.people[0].name).toBe("Jane Mokoena");
    expect(fake.asked.length).toBe(asked);
    // A day later the answer is stale and Fennec is down: asked, refused, and the last answer still shown.
    await sql`UPDATE contact_matches SET fetched_at = now() - interval '25 hours', checked_at = now() - interval '25 hours'`;
    expect(await matchesFor({ tenantId: f.tenantId, clientId: "cli_calls", e164: CALLER }, { env: e() }))
      .toEqual([expect.objectContaining({ name: "Jane Mokoena" })]);
    expect((await listCalls({ id: ADMIN, role: "admin" }))[0].contact?.people[0].name).toBe("Jane Mokoena");
  });

  it("call.completed names the contact only when exactly one matched", async () => {
    fake.people.set(CALLER, [{ contactId: "ct_jane", name: "Jane Mokoena", company: null }]);
    const c = await f.customerCall("CA" + "1".repeat(32));
    await lookUpRingingCallers({ env: e() });
    await f.conferenceEvent({ ...c.room, CallSid: c.callSid, ParticipantLabel: c.plan.legId, StatusCallbackEvent: "participant-leave" });
    await f.callStatus(c.callSid, "completed");
    await f.conferenceEvent({ ...c.room, StatusCallbackEvent: "conference-end" });
    await sql`UPDATE fennec_links SET enabled_at = '2020-01-01'`;
    await exportCalls({ storageDir: env().STORAGE_DIR, env: e() });
    const [d] = await sql`SELECT body->>'fennecContactId' AS contact FROM fennec_deliveries`;
    expect(d.contact).toBe("ct_jane");
  });
});

describe("do not call, both ways (D24)", () => {
  it("a contact Fennec marks do-not-call is this client's do-not-call entry, and Cape's next dial is refused", async () => {
    fake.people.set("+27821234567", [{ contactId: "ct_dnc", name: "Do Not", company: null, doNotCall: true }]);
    configureOutbound({ on: true, selfDialE164: null });
    const ann = await f.agent("ann@example.com", "Ann");
    await beforeDial(ann.userId, "082 123 4567", { env: e() });
    expect(await sql`SELECT scope, scope_id, source, e164 FROM suppression_entries`).toEqual([
      { scope: "client", scope_id: "cli_calls", source: "fennec", e164: "+27821234567" }]);
    expect(await dialDecision(f.worker.engine, { ...ann, to: "082 123 4567", purpose: "service", source: "dialpad" }))
      .toMatchObject({ status: "refused", reason: "admission_refused", detail: "suppressed" });
    // Asked again later: one entry, not two; and an admin's removal in Cape is not undone by Fennec.
    await sql`UPDATE contact_matches SET fetched_at = now() - interval '25 hours', checked_at = now() - interval '25 hours'`;
    await beforeDial(ann.userId, "082 123 4567", { env: e() });
    await sql`UPDATE suppression_entries SET removed_at = now(), removed_by = ${ADMIN}`;
    await sql`UPDATE contact_matches SET fetched_at = now() - interval '25 hours', checked_at = now() - interval '25 hours'`;
    await beforeDial(ann.userId, "082 123 4567", { env: e() });
    expect((await sql`SELECT count(*)::int AS n FROM suppression_entries`)[0].n).toBe(1);
  });

  it("without the link, nothing is asked", async () => {
    await sql`UPDATE fennec_links SET enabled = false, enabled_at = NULL`;
    const ann = await f.agent("ann@example.com", "Ann");
    await beforeDial(ann.userId, "082 123 4567", { env: e() });
    await f.customerCall("CA" + "1".repeat(32));
    expect(await lookUpRingingCallers({ env: e() })).toBe(0);
    expect(fake.asked).toEqual([]);
  });
});

describe("Call with Cape (P4, D26)", () => {
  /** A line open today and a known customer: what a dial needs to pass the admission's other rules. */
  async function dialable(e164: string) {
    await sql`INSERT INTO calendars (id, tenant_id, name, time_zone, weekly, holiday_set, holiday_rule) VALUES ('cal_fennec', ${f.tenantId}, 'Codefox',
      'Africa/Johannesburg', ${JSON.stringify([1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })))}::jsonb, 'za', 'sunday-to-monday')`;
    await sql`INSERT INTO calendar_days (id, calendar_id, date, kind, reason)
      VALUES ('cdy_fennec', 'cal_fennec', to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD')::date, 'open', 'test')`;
    await knownCustomers(f.tenantId, "cli_calls", [e164]);
    // The test world prices the call (TEST_RATES): a rate an earlier file looked up live (Twilio parity) outlives resetDb
    // and would make this call's 2-hour bound overrun the day's budget — order-dependent, so it goes here.
    await sql`DELETE FROM call_rates WHERE driver = 'twilio' AND source IN ('looked-up', 'cdr')`;
    // …and the test world's own rates are seeded here rather than trusted: another file may have deleted them.
    for (const r of TEST_RATES) await sql`INSERT INTO call_rates (driver, country, number_kind, origin, component, usd_per_min, increment_seconds, source, note)
      VALUES (${r.driver}, ${r.country}, ${r.kind}, '*', ${r.component}, ${r.usdPerMin}, 60, 'test', 'fennec dial test')
      ON CONFLICT (driver, country, number_kind, origin, component) DO UPDATE SET usd_per_min = EXCLUDED.usd_per_min, increment_seconds = 60,
        source = 'test', note = EXCLUDED.note, source_url = NULL`;
  }

  it("a dial placed from Fennec carries its contact, passes the same admission, and its call lands on that contact", async () => {
    configureOutbound({ on: true, selfDialE164: null });
    await dialable("+27821234567");
    const ann = await f.agent("ann@example.com", "Ann");
    // Review F4 C1: the client is linked, so the dial needs Fennec's answer from the last minute — the route asks first.
    expect(await dialDecision(f.worker.engine, { ...ann, to: "+27821234567", purpose: "service", source: "fennec", sourceRef: "ct_jane" }))
      .toMatchObject({ status: "refused", reason: "admission_refused", detail: "fennec_unchecked" });
    await beforeDial(ann.userId, "+27821234567", { env: e() });
    const placed = await dialDecision(f.worker.engine, { ...ann, to: "+27821234567", purpose: "service", source: "fennec", sourceRef: "ct_jane" });
    expect(placed, JSON.stringify(placed)).toMatchObject({ status: "dialling" });
    expect(await sql`SELECT source, source_ref FROM outbound_attempts`).toEqual([{ source: "fennec", source_ref: "ct_jane" }]);
    // A prose "id" is refused before anything is decided.
    const ben = await f.agent("ben@example.com", "Ben");
    expect(await dialDecision(f.worker.engine, { ...ben, to: "+27821234567", purpose: "service", source: "fennec", sourceRef: "Jane Mokoena" }))
      .toEqual({ status: "refused", reason: "source_mismatch" });
  });

  it("review F4 C1: the dial pad asks Fennec every time (never the day-old cache); Fennec down, the dial is refused, fail closed", async () => {
    configureOutbound({ on: true, selfDialE164: null });
    await dialable("+27821234567");
    const ann = await f.agent("ann@example.com", "Ann");
    await beforeDial(ann.userId, "+27821234567", { env: e() });
    await beforeDial(ann.userId, "+27821234567", { env: e() });
    expect(fake.asked).toEqual(["+27821234567", "+27821234567"]);
    fake.down = true;
    await sql`UPDATE contact_matches SET fetched_at = fetched_at - interval '61 seconds', checked_at = checked_at - interval '61 seconds'`;
    await beforeDial(ann.userId, "+27821234567", { env: e() });
    expect(await dialDecision(f.worker.engine, { ...ann, to: "+27821234567", purpose: "service", source: "dialpad" }))
      .toMatchObject({ status: "refused", reason: "admission_refused", detail: "fennec_unchecked" });
  });

  it("a Fennec do-not-call refuses the click-to-call dial like any other", async () => {
    configureOutbound({ on: true, selfDialE164: null });
    fake.people.set("+27821234567", [{ contactId: "ct_dnc", name: "Do Not", company: null, doNotCall: true }]);
    const ann = await f.agent("ann@example.com", "Ann");
    await beforeDial(ann.userId, "+27821234567", { env: e() });
    expect(await dialDecision(f.worker.engine, { ...ann, to: "+27821234567", purpose: "service", source: "fennec", sourceRef: "ct_dnc" }))
      .toMatchObject({ status: "refused", reason: "admission_refused", detail: "suppressed" });
  });
});
