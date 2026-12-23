import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { sequenceEnrol, sequenceStop } from "@codefox/shared/suite/growth-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

/** Everything the other apps ask Fennec, through its one door and against a real database: each app with its own secret, and never another app's messages. */
const secret = (app: string) => `suite-door-${app}-0123456789abcdef-0123456789`;
process.env.APP_ORIGIN = "https://crm.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "codefox.test";
process.env.CAPE_FENNEC_SECRET = secret("cape");
process.env.CULPEO_FENNEC_SECRET = secret("communications");
process.env.ARCTIC_WEBHOOK_SECRET = secret("recall");
process.env.RECALL_WEBHOOK_SECRET = secret("recall-before");
process.env.LIBRARY_FENNEC_SECRET = secret("library");
process.env.LIBRARY_ORIGIN = "https://docs.test.invalid";
process.env.GROWTH_FENNEC_SECRET = secret("growth");
process.env.SECHURA_FENNEC_SECRET = secret("sechura");

describe("Fennec's suite door", () => {
  let sql: typeof import("@/db/client").sql;
  let m: typeof import("@codefox/shared/suite/fennec-messages.ts");
  let g: typeof import("@codefox/shared/suite/fennec-growth-messages.ts");
  let s: typeof import("@codefox/shared/suite/fennec-sechura-messages.ts");
  let call: typeof import("@codefox/shared/suite/call.ts").suiteCall;
  let door: (request: Request) => Promise<Response>;
  let orgId: string;

  const stamp = Date.now().toString(36);
  const email = `thandi-${stamp}@nkosi.test`;
  const staffEmail = `hugo-door-${stamp}@codefox.test`;
  const e164 = `+2783${String(Date.now() % 10_000_000).padStart(7, "0")}`;
  const contactId = newId("con");
  const companyId = newId("cmp");
  const at = () => new Date().toISOString();

  /** One ask, as `from`, signed with the secret it shares with Fennec (or `as`). */
  const ask = <A, B>(from: AppId, message: SuiteMessage<A, B>, data: A, as = secret(from)) =>
    call(message, data, { from, to: "fennec", peer: { origin: "https://crm.test.invalid", secret: as }, timeoutMs: 10_000, fetchImpl: ((url: string, init: RequestInit) => door(new Request(url, init))) as typeof fetch });

  beforeAll(async () => {
    const { db, sql: client } = await import("@/db/client");
    sql = client;
    m = await import("@codefox/shared/suite/fennec-messages.ts");
    g = await import("@codefox/shared/suite/fennec-growth-messages.ts");
    s = await import("@codefox/shared/suite/fennec-sechura-messages.ts");
    ({ suiteCall: call } = await import("@codefox/shared/suite/call.ts"));
    ({ POST: door } = await import("@/app/api/suite/call/route"));
    orgId = (await import("@/modules/library/pair")).libraryOrgId()!;
    const schema = await import("@/db/schema");
    await db.insert(schema.users).values({ id: newId("usr"), email: staffEmail, name: "Hugo", role: "admin" });
    await db.insert(schema.companies).values({ id: companyId, name: `Nkosi Racking ${stamp}` });
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Thandi", lastName: "Nkosi", email, normalizedEmail: email, phone: e164, normalizedPhone: e164, companyId });
  });
  afterAll(() => sql.end({ timeout: 5 }));

  it("answers Cape", async () => {
    expect(await ask("cape", m.contactByNumber, { e164 })).toMatchObject({ ok: true, data: { matches: [{ contactId, name: "Thandi Nkosi", doNotCall: false }] } });
    expect(await ask("cape", m.contactNumbers, { contactId })).toMatchObject({ ok: true, data: { found: true, numbers: [{ e164, label: "Mobile" }] } });
    expect(await ask("cape", m.contactsAdd, { staffEmail, people: [{ ref: "p1", name: "Thandi Nkosi", company: null, email, numbers: [e164] }] })).toMatchObject({ ok: true, data: { results: [{ ref: "p1", contactId, created: false }] } });
    expect(await ask("cape", m.leadFromCall, { callId: `int_${stamp}`, callUrl: "https://calls.test.invalid/calls/1", e164, name: null, staffEmail })).toMatchObject({ ok: true, data: { contactId, created: true } });
    expect(await ask("cape", m.contactRefuseCalls, { refusalId: `ref_${stamp}`, e164, source: "objection", reason: null })).toMatchObject({ ok: true, data: { marked: 1 } });
    expect(await ask("cape", m.contactByNumber, { e164 })).toMatchObject({ ok: true, data: { matches: [{ contactId, doNotCall: true }] } });
  });

  it("answers Culpeo, the same numbers Cape gets, and writes down which of them asked", async () => {
    expect(await ask("communications", m.contactByEmail, { email })).toMatchObject({ ok: true, data: { matches: [{ contactId }] } });
    expect(await ask("communications", m.contactNumbers, { contactId })).toMatchObject({ ok: true, data: { found: true, numbers: [{ e164 }] } });
    const read = await sql`select after->>'by' as by from audit_events where action = 'contact.numbers_read' and entity_id = ${contactId} order by created_at`;
    expect(read.map((row) => row.by)).toEqual(["cape", "culpeo"]);
    expect(await ask("communications", m.leadFromConversation, { conversationId: `conv_${stamp}`, conversationUrl: "https://help.test.invalid/c/1", name: "Thandi Nkosi", email, company: null, message: "Hello", staffEmail })).toMatchObject({ ok: true, data: { contactId } });
  });

  it("answers Arctic, with the secret it has and the one being replaced", async () => {
    expect(await ask("recall", m.contactsOfMeeting, { reader: staffEmail, emails: [email] })).toMatchObject({ ok: true, data: { people: [{ email, contactId }] } });
    expect(await ask("recall", m.contactsOfMeeting, { reader: `nobody-${stamp}@codefox.test`, emails: [email] }, secret("recall-before"))).toEqual({ ok: true, data: { people: [] } });
    expect(await ask("recall", m.bookingGuest, { ref: "fnc.nobody" })).toEqual({ ok: true, data: { guest: null } });
    const booking = { id: `bkg_${stamp}`, status: "booked" as const, title: "Intro", startsAt: at(), endsAt: at(), host: { email: staffEmail, name: null }, guest: { email: `stranger-${stamp}@nowhere.test`, name: "Stranger" }, note: null, cancelledBy: null, ref: null, shared: false, changedAt: at() };
    expect(await ask("recall", m.bookingFile, booking)).toEqual({ ok: true, data: { filed: false } });
  });

  it("answers Library for its own organisation only", async () => {
    const lookup = { v: 1 as const, source: "library" as const, id: `msg_${stamp}`, emittedAt: at(), type: "library.contacts.place" as const, emails: [email] };
    expect(await ask("library", m.roomLookup, { ...lookup, orgId })).toMatchObject({ ok: true, data: { companies: [{ id: companyId }] } });
    expect(await ask("library", m.roomLookup, { ...lookup, orgId: "org_another.test" })).toMatchObject({ ok: false, status: 403, error: "unknown_org" });
  });

  it("answers Swift", async () => {
    expect(await ask("growth", g.contactsChanged, { ids: [contactId, "con_gone"] })).toMatchObject({ ok: true, data: { contacts: [{ id: contactId, email }] } });
    expect(await ask("growth", g.contactsChanged, { cursor: "bm90LWEtY3Vyc29y", limit: 10 })).toMatchObject({ ok: false, status: 400, error: "invalid_cursor" });
    expect(await ask("growth", g.companiesChanged, { ids: [companyId] })).toMatchObject({ ok: true, data: { companies: [{ id: companyId }] } });
    expect(await ask("growth", g.dealsChanged, { ids: ["del_gone"] })).toMatchObject({ ok: true, data: { deals: [] } });
    const said = at();
    expect(await ask("growth", g.contactRefuseEmail, { contactId, reason: "unsubscribed", at: said })).toMatchObject({ ok: true, data: { found: true, changed: true } });
    expect(await ask("growth", g.contactAllowEmail, { email, at: said, liftedAt: at(), liftedBy: null })).toEqual({ ok: true, data: { state: "allowed" } });
    const heard = { itemUrl: "https://swift.test.invalid/inbox/1", source: "Bluesky", staffEmail };
    expect(await ask("growth", g.contactNote, { ...heard, mentionId: `mnt_${stamp}`, contactId, body: "Asked about bays." })).toMatchObject({ ok: true, data: { created: true } });
    expect(await ask("growth", g.contactNote, { ...heard, mentionId: `mnt_x${stamp}`, contactId: "con_gone", body: "Asked." })).toMatchObject({ ok: false, status: 404, error: "contact_not_found" });
    expect(await ask("growth", g.leadFromMention, { ...heard, mentionUrl: "https://social.test.invalid/1", mentionId: `mnt_l${stamp}`, name: "Maria Santos", handle: `@maria-${stamp}`, profileUrl: "https://social.test.invalid/maria", company: null, email: null, words: "Lead times?" })).toMatchObject({ ok: true, data: { created: true } });
    expect(await ask("growth", g.leadFromPerson, { personId: `con_${stamp}`, personUrl: "https://swift.test.invalid/contacts/1", email: `priya-${stamp}@harbour.test`, firstName: "Priya", lastName: "Nair", company: null, arrived: "Signed up on a form", note: null, staffEmail, doNotMail: null })).toMatchObject({ ok: true, data: { created: true } });
    expect(await ask("growth", g.sequencesRead, { actorEmail: staffEmail })).toMatchObject({ ok: true, data: { handedAt: null } });
    expect(await ask("growth", g.sequencesHandOver, { actorEmail: `nobody-${stamp}@codefox.test` })).toMatchObject({ ok: true, data: { ok: false } });
  });

  it("answers Sechura as the person looking", async () => {
    expect(await ask("sechura", s.companySearch, { q: `Nkosi Racking ${stamp}`, viewerEmail: staffEmail })).toMatchObject({ ok: true, data: { companies: [{ id: companyId }] } });
    const nobody = await ask("sechura", s.companySearch, { q: "Nkosi", viewerEmail: `nobody-${stamp}@codefox.test` });
    expect(nobody).toMatchObject({ ok: true });
    expect(JSON.stringify(nobody)).not.toContain(companyId);
    expect(await ask("sechura", s.companyRead, { companyId, viewerEmail: staffEmail, people: true })).toMatchObject({ ok: true });
    expect(await ask("sechura", s.dealRead, { dealId: "del_gone" })).toMatchObject({ ok: true });
  });

  it("opens no app's messages to another app, whatever it signs with", async () => {
    const senders: Record<string, readonly SuiteMessage<never, unknown>[]> = {
      cape: [m.contactByEmail, g.contactsChanged, s.companySearch, m.roomLookup] as never,
      communications: [m.contactByNumber, m.contactsAdd, g.leadFromMention] as never,
      recall: [m.contactNumbers, m.contactByNumber] as never,
      library: [m.contactsOfMeeting, g.dealsChanged] as never,
      growth: [m.contactNumbers, m.contactByEmail, s.dealRead] as never,
      sechura: [m.contactNumbers, g.contactsChanged, m.contactsAdd] as never,
    };
    for (const [app, messages] of Object.entries(senders)) {
      for (const message of messages) expect(await ask(app as AppId, message, {} as never), `${app} ${message.name}`).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
    }
    expect(await ask("cape", m.contactByNumber, { e164 }, secret("communications"))).toMatchObject({ ok: false, status: 401, error: "bad_signature" });
    expect(await ask("corsac", m.contactByNumber, { e164 }, secret("cape"))).toMatchObject({ ok: false, status: 404, error: "not_configured" });
  });

  it("keeps an event once, and only one of its own organisation", async () => {
    const id = `int_${stamp}`;
    const ended = { type: "call.completed", id, orgId: "org_codefox_test" };
    expect(await ask("cape", m.callTell, ended)).toEqual({ ok: true, data: { accepted: true, replay: false } });
    expect(await ask("cape", m.callTell, ended)).toEqual({ ok: true, data: { accepted: true, replay: true } });
    expect(await ask("cape", m.callTell, { ...ended, orgId: "org_another_test" })).toMatchObject({ status: 403, error: "wrong_organisation" });
    expect(await ask("cape", m.callTell, { ...ended, type: "call.unknown" })).toMatchObject({ status: 400, error: "invalid_body" });
    const question = {
      v: 1 as const, source: "library" as const, orgId, id: `rq_${stamp}`, emittedAt: at(), type: "library.room.question" as const,
      room: { id: "room_1", name: "Racking", preparedFor: null, dealId: null }, invitee: { id: "inv_1", name: "Thandi", email, fennecContactId: null },
      question: { id: "q_1", ref: "Q1", body: "When can you start?", on: "The deck", askedAt: at() },
    };
    expect(await ask("library", m.roomTell, question)).toEqual({ ok: true, data: { accepted: true, replay: false } });
    expect(await ask("library", m.roomTell, { ...question, orgId: "org_another.test" })).toMatchObject({ status: 403, error: "unknown_org" });
    const batch = { batchId: `bat_${stamp}`, events: [{ kind: "score" as const, contactId, at: at(), score: 64, band: null, url: null }] };
    expect(await ask("growth", g.timelineTell, batch)).toEqual({ ok: true, data: { accepted: true, replay: false } });
    expect(await ask("growth", g.timelineTell, batch)).toEqual({ ok: true, data: { accepted: true, replay: true } });
    expect(await ask("library", m.callTell, ended)).toMatchObject({ status: 403, error: "not_allowed" });
    const kept = await sql`select source from webhook_deliveries where payload->>'id' in (${id}, ${question.id}) or payload->>'batchId' = ${batch.batchId} order by source`;
    expect(kept.map((row) => row.source)).toEqual(["cape", "growth", "library"]);
  });

  it("asks Swift to start and to stop a sequence, and fails the job when Swift does not take it", async () => {
    const { deliverToGrowth } = await import("@/modules/integrations/growth/sequences");
    process.env.GROWTH_ORIGIN = "https://swift.test.invalid";
    const taken: unknown[] = [];
    let ready = true;
    vi.stubGlobal("fetch", standInDoor("growth", secret("growth"), [
      answers(sequenceEnrol, (ask) => (taken.push(ask), ready ? { accepted: true as const, replay: false } : refuse("not_yet", 409))),
      answers(sequenceStop, (ask) => (taken.push(ask), { accepted: true as const, replay: false })),
    ]));
    const queuedAt = at();
    await deliverToGrowth("enrol", "job_1", { sequenceId: "seq_1", contactId, queuedAt });
    await deliverToGrowth("stop", "job_2", { dealId: "del_1", reason: "deal_won" });
    expect(taken).toEqual([{ key: "job_1", sequenceId: "seq_1", contactId, dealId: null, at: queuedAt }, expect.objectContaining({ key: "job_2", contactId: null, dealId: "del_1", reason: "deal_won" })]);
    ready = false;
    await expect(deliverToGrowth("enrol", "job_3", { sequenceId: "seq_1", contactId, queuedAt })).rejects.toThrow("409");
    vi.unstubAllGlobals();
  });

  it("gives every message a name of its own", () => {
    const names = [m, g, s].flatMap((group) => Object.values(group).flatMap((message) => ("name" in message ? [(message as SuiteMessage<unknown, unknown>).name] : [])));
    expect(names).toHaveLength(29);
    expect(new Set(names).size).toBe(names.length);
  });
});
