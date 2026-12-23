import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { sql } = await import("drizzle-orm");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { complianceAsks, instanceSettings, users } = await import("@/lib/db/schema");
const { createSegment } = await import("@/lib/audience/segments");
const { activityPage } = await import("@/lib/audit/read");
const { activitySentence } = await import("@/lib/audit/words");
const { ERASE_COPY } = await import("./people/copy");
const { callTool } = await import("@/lib/mcp/tools");
const { findPerson, whatGoes } = await import("./people/find");
const { erasePerson } = await import("./people/erase");
const { exportSection } = await import("./people/export");

const ok = <T,>(v: T | { error: string }): T => {
  if (v && typeof v === "object" && "error" in v) throw new Error((v as { error: string }).error);
  return v as T;
};
const { askPage, sendBackEraseAsk, waitingEraseAsks } = await import("./people/erase-asks");
const { stopPerson } = await import("./people/stops");
const { readSubjectInput, readSubjectRef, subjectOf } = await import("./people/subject");

type U = typeof users.$inferSelect;
let manager: U;
let agent: U;

const ANA = "con_ana000000001";
const FEN = "con_fennec000001";

const input = (email: string, handles: string[] = []) => {
  const r = readSubjectInput(email, handles);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const recordOf = async (email: string, handles: string[] = []) => findPerson(getDb(), await subjectOf(getDb(), input(email, handles)), email);
const count = async (q: ReturnType<typeof sql>) => ((await getDb().execute(q)) as unknown as Array<{ n: number }>)[0]!.n;

async function seed() {
  const db = getDb();
  await db.execute(sql`INSERT INTO contacts (id, email, normalized_email, first_name, source) VALUES (${ANA}, 'Ana.Lopez@gmail.com', 'ana.lopez@gmail.com', 'Ana', 'added')`);
  await db.execute(sql`INSERT INTO contacts (id, email, normalized_email, first_name, source, managed_by, fennec_contact_id) VALUES (${FEN}, 'kofi@northbay.test', 'kofi@northbay.test', 'Kofi', 'fennec', 'fennec', 'fc_1')`);
  await db.execute(sql`INSERT INTO campaigns (id, name, document) VALUES ('cmp_erase0000001', 'Spring racking offer', '{}'::jsonb)`);
  await db.execute(sql`INSERT INTO campaign_recipients (campaign_id, contact_id, email, state, sent_at) VALUES ('cmp_erase0000001', ${ANA}, 'ana.lopez@gmail.com', 'sent', now())`);
  await db.execute(sql`INSERT INTO email_events (campaign_id, contact_id, type, at) VALUES ('cmp_erase0000001', ${ANA}, 'open', now())`);
  await db.execute(sql`INSERT INTO testimonials (id, source, state, text, words_key, author_name, speaker_email) VALUES ('tst_erase0000001', 'added', 'waiting', 'Racking went up in a day.', 'wk1', 'Ana Lopez', 'ana.lopez+quotes@gmail.com')`);
  await db.execute(sql`INSERT INTO mentions (id, kind, remote_id, source, network, url, words_until, heard_at, author_handle, author_key, words) VALUES ('mnt_erase0000001', 'mention', 'at://ana/1', 'bluesky', 'bluesky', 'https://bsky.app/ana/1', now() + interval '30 days', now(), '@ana.bsky.social', 'bluesky:did:plc:ana', 'Larkmoor racking is solid')`);
  const seg = await createSegment(db, manager, { name: "Everyone", rules: { match: "all", rules: [] } });
  if ("error" in seg) throw new Error(seg.error);
  await db.execute(sql`INSERT INTO ad_connections (id, platform, kind, label) VALUES ('acn_erase0000001', 'meta', 'sign_in', 'Meta')`);
  await db.execute(sql`INSERT INTO ad_accounts (id, connection_id, platform, remote_id, name) VALUES ('aac_erase0000001', 'acn_erase0000001', 'meta', 'act_1', 'Larkmoor (Meta)')`);
  await db.execute(sql`INSERT INTO ad_audiences (id, name, segment_id, kind) VALUES ('aud_erase0000001', 'Customers', ${seg.id}, 'people')`);
  await db.execute(sql`INSERT INTO ad_audience_destinations (audience_id, account_id) VALUES ('aud_erase0000001', 'aac_erase0000001')`);
  await db.execute(sql`INSERT INTO ad_audience_people (audience_id, account_id, member_key, contact_id, sent, sent_at) VALUES ('aud_erase0000001', 'aac_erase0000001', 'mk1', ${ANA}, '{}'::jsonb, now())`);
}

beforeEach(async () => {
  await resetDb();
  [manager, agent] = await getDb()
    .insert(users)
    .values([
      { id: "usr_manager", email: "tamsin@larkmoor.test", name: "Tamsin Reed", role: "admin" },
      { id: "usr_agent", email: "fox@agents.larkmoor.test", name: "Fox", role: "member", kind: "agent" },
    ])
    .returning();
  await seed();
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

describe("erasing a person", () => {
  it("removes every section the record showed, keeps the address on Do not mail and queues the platforms' removals", async () => {
    const handles = ["bluesky:ana.bsky.social"];
    const before = await recordOf("ana.lopez@gmail.com", handles);
    expect(before.sections.filter((s) => s.found).map((s) => s.area)).toEqual(expect.arrayContaining(["core", "paid", "feedback", "listening"]));
    const done = await erasePerson(getDb(), manager, input("ana.lopez@gmail.com", handles), { fingerprint: before.fingerprint, received: "2026-12-01" });
    expect(done).toMatchObject({ erased: 1, left: [] });
    const after = await recordOf("ana.lopez@gmail.com", handles);
    expect(after.sections.filter((s) => s.found).map((s) => [s.area, s.found!.count])).toEqual([
      ["core", 1],
      ["listening", 1],
    ]);
    expect(await count(sql`SELECT count(*)::int AS n FROM suppressions WHERE normalized_email = 'ana.lopez@gmail.com' AND removed_at IS NULL`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM ad_audience_people WHERE contact_id IS NULL AND removing AND member_key LIKE 'erased-%'`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'compliance.person_erased' AND meta->>'received' = '2026-12-01' AND meta::text NOT ILIKE '%lopez%'`)).toBe(1);
    expect(after.before).toMatchObject({ action: "compliance.person_erased" });
  });

  it("leaves a contact Fennec manages, and the page, the record and the asker are told exactly that", async () => {
    const before = await recordOf("kofi@northbay.test");
    const asked = await callTool({ user: manager, keyRef: "foxden_gateway" }, "erase_person_data", { email: "kofi@northbay.test", fingerprint: before.fingerprint });
    expect(asked.structuredContent).toMatchObject({ asked: true });
    const done = await erasePerson(getDb(), manager, input("kofi@northbay.test"), { fingerprint: before.fingerprint });
    expect(done).toMatchObject({ erased: 0, left: [{ name: "Kofi" }] });
    expect(await count(sql`SELECT count(*)::int AS n FROM contacts WHERE id = ${FEN}`)).toBe(1);
    expect(ERASE_COPY.fennecLeft("Kofi")).toMatch(/erase them in Fennec\. When Fennec drops the contact, this app archives its copy/);
    expect(ERASE_COPY.erased(0, 1)).toMatch(/managed in Fennec and stays until erased there/);
    const entries = (await activityPage(getDb(), { actions: ["compliance.person_erased"] })).entries;
    expect(entries.map((e) => activitySentence(e))).toEqual([expect.stringMatching(/contact managed in Fennec stays until erased there$/)]);
    const told = (await getDb().execute(sql`SELECT title FROM inbox_notices WHERE group_key LIKE 'compliance_ask:%' AND title LIKE '%asked about%'`)) as unknown as Array<{ title: string }>;
    expect(told.map((t) => t.title)).toEqual([expect.stringMatching(/their contact is managed in Fennec, to be erased there$/)]);
  });

  it("leaves what is tied to a contact Fennec manages with it (bounces, address health, import problems, its quote's release), and takes the rest of the mailbox", async () => {
    const db = getDb();
    await db.execute(sql`INSERT INTO imports (id, kind, state) VALUES ('imp_fennec000001', 'csv', 'done')`);
    await db.execute(sql`INSERT INTO import_problems (import_id, file_index, line, reason, normalized_email, cells) VALUES ('imp_fennec000001', 0, 2, 'duplicate', 'kofi@northbay.test', '{}'::jsonb), ('imp_fennec000001', 0, 5, 'invalid', 'kofi+fair@northbay.test', '{}'::jsonb)`);
    await db.execute(sql`INSERT INTO bounce_reports (id, source, delivery_key, kind, address, contact_id, code, detail, matched, action, reported_at) VALUES ('bnc_fennec000001', 'ses', 'dk1', 'soft', 'kofi@northbay.test', ${FEN}, '452', 'Mailbox full', 'address_only', 'counted', now()), ('bnc_fennec000002', 'ses', 'dk2', 'soft', 'kofi+fair@northbay.test', NULL, '452', 'Mailbox full', 'address_only', 'counted', now())`);
    await db.execute(sql`INSERT INTO address_health (normalized_email, soft_in_row, last_soft_at) VALUES ('kofi@northbay.test', 1, now()), ('kofi+fair@northbay.test', 1, now())`);
    await db.execute(sql`INSERT INTO testimonials (id, source, state, text, words_key, author_name, contact_id) VALUES ('tst_fennec000001', 'added', 'waiting', 'Delivered on the day.', 'wk2', 'Kofi', ${FEN})`);
    await db.execute(sql`INSERT INTO testimonial_releases (id, testimonial_id, template_id, signer_name, signer_email, words_key, state) VALUES ('rel_fennec000001', 'tst_fennec000001', 'tpl_1', 'Kofi', 'kofi@northbay.test', 'wk2', 'signed')`);
    const before = await recordOf("kofi@northbay.test");
    expect(await erasePerson(db, manager, input("kofi@northbay.test"), { fingerprint: before.fingerprint })).toMatchObject({ erased: 0, left: [{ name: "Kofi" }] });
    const left = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as Array<{ k: string }>).map((r) => r.k);
    expect(await left(sql`SELECT normalized_email AS k FROM import_problems ORDER BY 1`)).toEqual(["kofi@northbay.test"]);
    expect(await left(sql`SELECT id AS k FROM bounce_reports ORDER BY 1`)).toEqual(["bnc_fennec000001"]);
    expect(await left(sql`SELECT normalized_email AS k FROM address_health ORDER BY 1`)).toEqual(["kofi@northbay.test"]);
    expect(await left(sql`SELECT signer_email AS k FROM testimonial_releases`)).toEqual(["kofi@northbay.test"]);
  });

  it("refuses when the record changed since it was drawn, and erases nothing", async () => {
    const before = await recordOf("ana.lopez@gmail.com");
    await getDb().execute(sql`INSERT INTO email_events (campaign_id, contact_id, type, at) VALUES ('cmp_erase0000001', ${ANA}, 'open', now())`);
    expect(await erasePerson(getDb(), manager, input("ana.lopez@gmail.com"), { fingerprint: before.fingerprint })).toMatchObject({ error: expect.stringMatching(/changed/) });
    expect(await count(sql`SELECT count(*)::int AS n FROM contacts WHERE id = ${ANA}`)).toBe(1);
  });

  it("through a tool always waits, hold off too, and only a manager's press on the person's page releases it", async () => {
    await getDb().update(instanceSettings).set({ agentSendHold: false });
    const ctx = { user: manager, keyRef: "foxden_gateway" };
    const found = (await callTool(ctx, "find_person_data", { email: "ana.lopez@gmail.com" })).structuredContent as { fingerprint: string };
    const asked = await callTool(ctx, "erase_person_data", { email: "ana.lopez@gmail.com", fingerprint: found.fingerprint, note: "She wrote in asking" });
    expect(asked.structuredContent).toMatchObject({ asked: true });
    expect(await count(sql`SELECT count(*)::int AS n FROM contacts WHERE id = ${ANA}`)).toBe(1);
    const [ask] = await waitingEraseAsks(getDb());
    expect(ask).toMatchObject({ kind: "erase", state: "waiting" });
    expect(JSON.stringify(ask)).not.toMatch(/lopez/i);
    expect(await erasePerson(getDb(), agent, input("ana.lopez@gmail.com"), { fingerprint: found.fingerprint })).toMatchObject({ error: expect.any(String) });
    expect((await callTool({ user: agent, keyRef: "foxden_gateway" }, "erase_person_data", { email: "ana.lopez@gmail.com", fingerprint: found.fingerprint })).isError).toBe(true);
    const page = askPage(ask!)!;
    const fromPage = readSubjectRef(page.split("/").at(-1)!)!;
    const record = await findPerson(getDb(), await subjectOf(getDb(), fromPage), fromPage.email);
    expect(await erasePerson(getDb(), manager, fromPage, { fingerprint: record.fingerprint })).toMatchObject({ erased: 1 });
    expect(await getDb().select().from(complianceAsks)).toEqual([expect.objectContaining({ state: "released", subjectSealed: null, answeredBy: "usr_manager" })]);
  });

  it("an erase by address alone leaves an ask that also named a handle waiting, and its asker is not told erased", async () => {
    const ctx = { user: manager, keyRef: "foxden_gateway" };
    const handles = ["bluesky:ana.bsky.social"];
    const withHandle = (await callTool(ctx, "find_person_data", { email: "ana.lopez@gmail.com", handles })).structuredContent as { fingerprint: string };
    expect(await callTool(ctx, "erase_person_data", { email: "ana.lopez@gmail.com", handles, fingerprint: withHandle.fingerprint })).toMatchObject({ structuredContent: { asked: true } });
    const byAddress = await recordOf("ana.lopez@gmail.com");
    ok(await erasePerson(getDb(), manager, input("ana.lopez@gmail.com"), { fingerprint: byAddress.fingerprint }));
    expect(await count(sql`SELECT count(*)::int AS n FROM mentions WHERE id = 'mnt_erase0000001'`)).toBe(1);
    expect(await waitingEraseAsks(getDb())).toEqual([expect.objectContaining({ state: "waiting" })]);
    expect(await count(sql`SELECT count(*)::int AS n FROM inbox_notices WHERE group_key LIKE 'compliance_ask:%:answer'`)).toBe(0);
    const all = await recordOf("ana.lopez@gmail.com", handles);
    ok(await erasePerson(getDb(), manager, input("ana.lopez@gmail.com", handles), { fingerprint: all.fingerprint }));
    expect(await waitingEraseAsks(getDb())).toEqual([]);
  });

  it("shows an erase ask's note, which may name the person, to managers only", async () => {
    const ctx = { user: manager, keyRef: "foxden_gateway" };
    const found = (await callTool(ctx, "find_person_data", { email: "ana.lopez@gmail.com" })).structuredContent as { fingerprint: string };
    await callTool(ctx, "erase_person_data", { email: "ana.lopez@gmail.com", fingerprint: found.fingerprint, note: "Ana Lopez wrote in on Monday" });
    const [member] = await getDb().insert(users).values({ id: "usr_member", email: "ola@larkmoor.test", name: "Ola Berg", role: "member" }).returning();
    const { waitingForPeople } = await import("@/lib/outward/registry");
    expect((await waitingForPeople(getDb(), manager, "person_erase")).map((w) => w.note)).toEqual(["Ana Lopez wrote in on Monday"]);
    expect((await waitingForPeople(getDb(), member!, "person_erase")).map((w) => w.note)).toEqual([null]);
    const listed = await callTool({ user: member!, keyRef: "foxden_gateway" }, "list_waiting", {});
    expect(JSON.stringify(listed.structuredContent ?? listed)).not.toMatch(/Ana Lopez/);
  });

  it("never counts what an erase keeps (Do not mail) among what goes", async () => {
    const handles = ["bluesky:ana.bsky.social"];
    const before = await recordOf("ana.lopez@gmail.com", handles);
    const core = before.sections.find((s) => s.area === "core")!.found!.count;
    ok(await stopPerson(getDb(), manager, input("ana.lopez@gmail.com"), ["mail"], { via: "screen" }));
    const stopped = await recordOf("ana.lopez@gmail.com", handles);
    expect(stopped.sections.find((s) => s.area === "core")!.found).toMatchObject({ count: core + 1, stays: 1 });
    expect(whatGoes(stopped.sections).find((s) => s.name === stopped.sections.find((x) => x.area === "core")!.name)!.count).toBe(core);
    ok(await erasePerson(getDb(), manager, input("ana.lopez@gmail.com", handles), { fingerprint: stopped.fingerprint }));
    expect(whatGoes((await recordOf("ana.lopez@gmail.com", handles)).sections)).toEqual([]);
  });

  it("an erase sent back is recorded as an erase sent back, never as a loosening", async () => {
    const ctx = { user: manager, keyRef: "foxden_gateway" };
    const found = (await callTool(ctx, "find_person_data", { email: "ana.lopez@gmail.com" })).structuredContent as { fingerprint: string };
    await callTool(ctx, "erase_person_data", { email: "ana.lopez@gmail.com", fingerprint: found.fingerprint });
    const [ask] = await waitingEraseAsks(getDb());
    expect(await sendBackEraseAsk(getDb(), manager, ask!.id, "She asked us to keep her orders.")).toEqual({ sentBack: true });
    const entries = (await activityPage(getDb(), { actions: ["compliance.erase_sent_back", "compliance.change_sent_back"] })).entries;
    expect(entries.map((e) => [e.action, activitySentence(e)])).toEqual([["compliance.erase_sent_back", expect.stringMatching(/sent back an erase of a person's data/)]]);
  });

  it("reaches an import's refused lines, bounces and address health and a sign-up's waiting ads answer, contact or not, in the file and the erase", async () => {
    const db = getDb();
    await db.execute(sql`INSERT INTO imports (id, kind, state) VALUES ('imp_people000001', 'csv', 'done')`);
    await db.execute(sql`INSERT INTO import_problems (import_id, file_index, line, reason, normalized_email, cells) VALUES ('imp_people000001', 0, 4, 'duplicate', 'ana.lopez@gmail.com', '{"email":"ana.lopez@gmail.com","phone":"555 0100"}'::jsonb), ('imp_people000001', 0, 9, 'invalid', 'ana.lopez+trade@gmail.com', '{"email":"ana.lopez+trade@gmail.com"}'::jsonb)`);
    await db.execute(sql`INSERT INTO bounce_reports (id, source, delivery_key, kind, address, code, detail, matched, action, reported_at) VALUES ('bnc_people000001', 'ses', 'dk1', 'soft', 'analopez@googlemail.com', '452', 'Mailbox full', 'address_only', 'counted', now())`);
    await db.execute(sql`INSERT INTO address_health (normalized_email, soft_in_row, last_soft_at) VALUES ('analopez@googlemail.com', 1, now())`);
    await db.execute(sql`INSERT INTO forms (id, public_key, name, title, consent_wording) VALUES ('frm_people000001', 'pk1', 'Newsletter', 'Join', 'Yes please')`);
    await db.execute(sql`INSERT INTO form_signups (id, form_id, contact_id, state, topic_ids) VALUES ('fsu_people000001', 'frm_people000001', ${ANA}, 'pending', '{}')`);
    await db.execute(sql`INSERT INTO ad_signup_waits (signup_id, contact_id, answer, click_source) VALUES ('fsu_people000001', ${ANA}, 'yes', 'hosted')`);

    const handles: string[] = [];
    const before = await recordOf("ana.lopez@gmail.com", handles);
    const rows = async (area: string) => {
      const out: Array<{ kind: string }> = [];
      let cursor: string | null = null;
      do {
        const page = await exportSection(db, before.subject, area, cursor);
        out.push(...(page!.rows as Array<{ kind: string }>));
        cursor = page!.next;
      } while (cursor);
      return out.map((r) => r.kind);
    };
    expect((await rows("core")).filter((k) => k === "import_problem")).toHaveLength(2);
    expect(await rows("delivery")).toEqual(["bounce_report", "address_health"]);
    expect(await rows("paid")).toContain("ads_answer_waiting");

    ok(await erasePerson(db, manager, input("ana.lopez@gmail.com"), { fingerprint: before.fingerprint }));
    expect(await count(sql`SELECT count(*)::int AS n FROM import_problems`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM bounce_reports`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM address_health`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM ad_signup_waits`)).toBe(0);
  });

  it("Stop mailing puts every contact found as the same mailbox on Do not mail, not only the address typed", async () => {
    await getDb().execute(sql`INSERT INTO contacts (id, email, normalized_email, source) VALUES ('con_ananews00001', 'Ana.Lopez+news@gmail.com', 'ana.lopez+news@gmail.com', 'added')`);
    expect(await stopPerson(getDb(), manager, input("AnaLopez@googlemail.com"), ["mail"], { via: "screen" })).toEqual({ stopped: ["mail"] });
    const listed = ((await getDb().execute(sql`SELECT normalized_email AS e FROM suppressions WHERE removed_at IS NULL ORDER BY 1`)) as unknown as Array<{ e: string }>).map((r) => r.e);
    expect(listed).toEqual(["ana.lopez+news@gmail.com", "ana.lopez@gmail.com", "analopez@googlemail.com"]);
  });

  it("Stop everything records each area's own stop and is never held", async () => {
    await getDb().update(instanceSettings).set({ agentSendHold: true });
    const done = await stopPerson(getDb(), manager, input("ana.lopez@gmail.com", ["bluesky:ana.bsky.social"]), "all", { via: "tool" });
    expect(done).toEqual({ stopped: ["mail", "visits", "ads", "listening", "scoring", "outreach"] });
    const actions = ((await getDb().execute(sql`SELECT action FROM audit_events ORDER BY at, id`)) as unknown as Array<{ action: string }>).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["suppression.added", "inbox.author_forgotten", "scoring.stopped", "compliance.person_stopped"]));
    expect(await count(sql`SELECT count(*)::int AS n FROM score_objections WHERE contact_id = ${ANA} AND how = 'manager'`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM visit_objections WHERE contact_id = ${ANA}`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM ad_permissions WHERE contact_id = ${ANA} AND answer = 'no'`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM channel_permissions WHERE contact_id = ${ANA} AND channel = 'outreach' AND state = 'withdrawn'`)).toBe(1);
    expect(await count(sql`SELECT count(*)::int AS n FROM mentions`)).toBe(0);
  });

  it("a stop another area declares joins Stop everything and the tool, with no change to Compliance", async () => {
    const { AREA_PERSON } = await import("./people/areas");
    const scoring = AREA_PERSON.scoring as { person?: unknown };
    const was = scoring.person;
    const ran: string[] = [];
    scoring.person = {
      find: async () => null,
      export: async () => ({ rows: [], next: null }),
      stops: [{ key: "scoring", label: "Stop scoring", done: "they are no longer scored", applies: async () => true, run: async () => void ran.push("scoring") }],
    };
    try {
      const done = await stopPerson(getDb(), manager, input("ana.lopez@gmail.com"), "all", { via: "screen" });
      expect(done).toEqual({ stopped: ["mail", "visits", "ads", "scoring", "outreach"] });
      expect(ran).toEqual(["scoring"]);
      const said = (await callTool({ user: manager, keyRef: "foxden_gateway" }, "stop_person_data", { email: "ana.lopez@gmail.com", stops: ["scoring"] })).structuredContent;
      expect(said).toMatchObject({ stopped: ["scoring"], words: "They are no longer scored." });
      const { growthToolset } = await import("@/lib/mcp/tools");
      const schema = JSON.parse(JSON.stringify(growthToolset.find((t) => t.def.name === "stop_person_data")!.def.inputSchema)) as { properties: { stops: { items: { enum: string[] } } } };
      expect(schema.properties.stops.items.enum).toEqual(["mail", "visits", "ads", "listening", "scoring", "outreach", "results_mails", "report_links"]);
    } finally {
      scoring.person = was;
    }
  });
});
