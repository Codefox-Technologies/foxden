import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { StandInFennec } from "@/lib/test/fennec";

const SECRET = "growth-fennec-no-secret-0123456789abcdef";
const PORT = 58_841 + Number(process.env.VITEST_POOL_ID ?? 1);
process.env.GROWTH_FENNEC_SECRET = SECRET;
process.env.FENNEC_ORIGIN = `http://127.0.0.1:${PORT}`;
process.env.AI_FAKE_DIR = mkdtempSync(path.join(tmpdir(), "growth-no-"));

const { eq, sql } = await import("drizzle-orm");
const { resetDb, closeOwner, ownerSql } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { contacts, outreachDomains, outreachMailboxes, outreachMessages, users } = await import("@/lib/db/schema");
const { mailableFor, recordConsent } = await import("@/lib/audience/consent");
const { removeSuppression, suppressAddresses, suppressionOf, takeOffList } = await import("@/lib/audience/suppressions");
const { readFennec } = await import("@/lib/fennec/mirror");
const { reportToFennec } = await import("@/lib/fennec/report");
const { applyOutreachMessage } = await import("./engine/apply");
const { sortReply } = await import("./ai/sort");
const { leaveAlone } = await import("./replies");
const { admitBatch } = await import("./admit");
const { answerAsk, askState, askToken, closeUnansweredAsks } = await import("./ask");
const { withdrawAgreement, recordAgreement } = await import("./agreements");
const { ADMIT_WORDS, REPLY_WORDS } = await import("./words");
const { POST } = await import("@/app/api/public/outreach-ask/[token]/route");

const fennec = new StandInFennec(SECRET);
const db = getDb();
const ANA = "ana@fallow.test";
const ALIAS = "ana.reid@fallow.test";
const NOW = new Date("2026-12-22T12:00:00Z");
let manager: typeof users.$inferSelect;
let ana: string;

beforeAll(() => fennec.listen(PORT));
beforeEach(async () => {
  await resetDb();
  fennec.reset();
  fennec.contacts.clear();
  [manager] = (await db.insert(users).values({ id: "usr_manager", email: "tamsin@larkmoor.test", name: "Tamsin Reed", role: "admin" }).returning()) as [typeof manager];
  fennec.put({ id: "con_ana", email: ANA });
  await readFennec(db);
  ana = (await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, ANA)))[0]!.id;
  await db.transaction((tx) => recordConsent(tx, [{ contactId: ana, topicId: "top_newsletter", kind: "subscribed", basis: "consent", source: "member", evidence: {} }]));
  const D = "outreach.larkmoor.test";
  await db.insert(outreachDomains).values({ id: "dom_out", domain: D, organisation: D, status: "passing", dkimSelector: "google", checks: {} as never, createdBy: manager.id });
  await db.insert(outreachMailboxes).values({ id: "mbx_out", domainId: "dom_out", address: `hello@${D}`, ownerId: manager.id, provider: "practice", state: "active", createdBy: manager.id });
  await db.execute(sql`INSERT INTO sequences (id, name, time_zone) VALUES ('seq_spring', 'Spring', 'UTC'), ('seq_autumn', 'Autumn', 'UTC')`);
  await db.execute(sql`INSERT INTO sequence_versions (id, sequence_id, number, state, definition, fingerprint) SELECT replace(id, 'seq_', 'sqv_'), id, 1, 'live', '{}', ${"0".repeat(64)} FROM sequences`);
  await db.execute(sql`
    INSERT INTO enrolments (id, sequence_id, version_id, contact_id, address, mailbox_id, state, basis, region, rule_version_id, address_kind, subscriber, entered_via)
    SELECT v.id, 'seq_' || v.s, 'sqv_' || v.s, ${ana}, ${ANA}, 'mbx_out', 'active', 'cold', 'GB', r.id, 'named', 'corporate', 'screen'
    FROM (VALUES ('enr_spring00001', 'spring'), ('enr_autumn00001', 'autumn')) AS v (id, s), (SELECT id FROM outreach_rule_versions LIMIT 1) r`);
});
afterAll(async () => {
  await fennec.close();
  await closeOwner();
  await closeDb();
});

async function answers(text: string, over: Partial<typeof outreachMessages.$inferInsert> = {}) {
  const [row] = await db
    .insert(outreachMessages)
    .values({ id: "oms_answer00001", mailboxId: "mbx_out", enrolmentId: "enr_spring00001", contactId: ana, direction: "in", kind: "reply", providerId: "p1", fromAddress: ANA, text, at: NOW, ...over })
    .returning();
  await db.transaction((tx) => applyOutreachMessage(tx, { row: row!, enrolment: { id: "enr_spring00001", sequenceId: "seq_spring", contactId: ana }, returnsOn: null }));
  return sortReply(db, row!.id);
}
const entry = async (email = ANA) => {
  const row = await suppressionOf(db, email);
  return row && !row.removedAt ? { reason: row.reason, source: row.source, note: row.note, by: row.createdBy } : null;
};
const newsletter = async () => (await mailableFor(db, "top_newsletter", [ana])).get(ana)!.mailable;
const label = async () => (await db.select({ label: outreachMessages.label }).from(outreachMessages))[0]!.label;
const autumn = async () => ((await db.execute(sql`SELECT state FROM enrolments WHERE id = 'enr_autumn00001'`)) as unknown as Array<{ state: string }>)[0]!.state;
const flag = () => fennec.contacts.get("con_ana")!.unsubscribedAt;
const AI_NO = { reason: "unsubscribed", source: "outreach", note: REPLY_WORDS.aiReadNo, by: null };
const OWN_NO = { ...AI_NO, note: null };

describe("a no stops all email", () => {
  it.each(["No, thank you.", "Not interested", "Please do not email me again"])("a reply AI reads as a no: %s", async (text) => {
    expect(await newsletter()).toBe(true);
    expect(await answers(text, { fromAddress: ALIAS })).toBe("labelled");
    expect([await label(), await entry(), await entry(ALIAS)]).toEqual(["left_alone", AI_NO, AI_NO]);
    expect([await newsletter(), await autumn()]).toEqual([false, "stopped"]);
  });

  it("a no AI read reaches Fennec once, and a manager who takes it off gets all of it back", async () => {
    await answers("No, thank you.");
    for (let i = 0; i < 2; i++) {
      await reportToFennec(db);
      await readFennec(db);
    }
    expect(fennec.unsubscribes).toEqual([expect.objectContaining({ email: ANA, reason: "unsubscribed" })]);
    expect([flag(), await entry()]).toEqual([expect.any(String), AI_NO]);
    expect(await removeSuppression(db, manager, ANA, "screen")).toMatchObject({ removed: true });
    await reportToFennec(db);
    await readFennec(db);
    expect(await sortReply(db, "oms_answer00001")).toBe("skipped");
    expect([flag(), await entry(), await newsletter()]).toEqual([null, null, true]);
  });

  it("an address on the list already keeps its reason", async () => {
    await suppressAddresses(db, [{ normalizedEmail: ANA, reason: "complained", source: "provider", note: "Marked as spam" }]);
    await answers("No, thank you.");
    expect(await entry()).toMatchObject({ reason: "complained", source: "provider", note: "Marked as spam" });
  });

  it("words that ask to stop, whichever of their addresses they came from", async () => {
    await db.update(contacts).set({ email: "ana@new.test", normalizedEmail: "ana@new.test" }).where(eq(contacts.id, ana));
    await answers("Leave me alone", { kind: "stop_request", fromAddress: ALIAS });
    expect([await entry("ana@new.test"), await entry(), await entry(ALIAS)]).toEqual([OWN_NO, OWN_NO, OWN_NO]);
  });

  it("No on the ask's page, after a Yes and pressed again", async () => {
    const parts = { enrolmentId: "enr_spring00001", contactId: ana };
    await ownerSql()`UPDATE outreach_rule_versions SET rule = jsonb_set((rule #>> '{}')::jsonb, '{must_carry,consent_ask}', '"May we write to you?"')`;
    const press = (choice: string) => POST(new Request("http://growth.test/ask", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `choice=${choice}` }), { params: Promise.resolve({ token: askToken(parts) }) });
    expect(await answerAsk(db, parts, "yes", { browser: null })).toMatchObject({ answered: "granted" });
    expect([await entry(), await newsletter()]).toEqual([null, true]);
    expect((await press("no")).headers.get("location")).toContain("answered=no");
    expect([await entry(), await newsletter(), await autumn()]).toEqual([OWN_NO, false, "stopped"]);
    await db.execute(sql`UPDATE suppressions SET removed_at = now()`);
    expect((await press("no")).headers.get("location")).toContain("answered=no");
    expect(await entry()).toEqual(OWN_NO);
  });

  it("a member who presses it on a reply, for the address it came from too", async () => {
    await answers("We have a supplier, thanks.", { fromAddress: ALIAS });
    expect(await leaveAlone(db, manager, { messageId: "oms_answer00001" })).toEqual({ stopped: 1 });
    expect([await entry(), await entry(ALIAS)]).toEqual([{ ...OWN_NO, by: manager.id }, { ...OWN_NO, by: manager.id }]);
  });
});

describe("what is not a no stops no other email", () => {
  it.each([
    ["Not now, try me again in March.", "not_now"],
    ["No, I am the wrong person, speak to my colleague Ben.", "wrong_person"],
    ["Is there no way to see it before we buy?", "other"],
    ["No problem, send me a quote.", "interested"],
  ])("%s", async (text, as) => {
    expect(await answers(text)).toBe("labelled");
    expect([await label(), await entry(), await newsletter(), await autumn()]).toEqual([as, null, true, "active"]);
  });

  it("an out-of-office", async () => {
    expect(await answers("No, I am away until Monday. Not interested in work.", { kind: "out_of_office" })).toBe("skipped");
    expect([await label(), await entry(), await newsletter()]).toEqual([null, null, true]);
  });

  it("a forged no that reaches the sorter", async () => {
    expect(await answers("No thank you", { unverified: true })).toBe("skipped");
    expect([await label(), await entry(), await newsletter(), await autumn()]).toEqual([null, null, true, "active"]);
  });

  it("a stop whose sender could not be verified stops their sequences and waits for a person", async () => {
    await answers("Unsubscribe", { kind: "stop_request", unverified: true });
    expect([await entry(), await newsletter(), await autumn()]).toEqual([null, true, "stopped"]);
    expect(await leaveAlone(db, manager, { messageId: "oms_answer00001" })).toEqual({ stopped: 0 });
    expect([await entry(), await newsletter()]).toEqual([{ ...OWN_NO, by: manager.id }, false]);
  });
});

describe("off the do-not-mail list, and outreach", () => {
  const NAME = "ana";
  const parts = { enrolmentId: "enr_spring00001", contactId: "" };
  const spare = { id: "stp_1", kind: "email", after_days: 0, thread: "new", subject: "Hello", body: "Hello", variants: [] };
  const admits = async () => {
    const [contact] = await db.select().from(contacts).where(eq(contacts.id, ana));
    const [a] = await admitBatch(db, { version: 1, mailbox_ids: ["mbx_out"], window: null, tracking: { opens: false, clicks: false }, steps: [spare] } as never, [{ contact: contact as never, prospect: null, reasonWords: "A new depot.", lines: {} }], { now: new Date(), mx: () => true });
    return a!.answer === "out" ? a!.words : a!.askOnce ? "asks first" : "in";
  };
  const askFirst = () => ownerSql()`UPDATE outreach_rule_versions SET rule = jsonb_set(jsonb_set((rule #>> '{}')::jsonb, '{must_carry,consent_ask}', '"May we write to you?"'), '{electronic}', (rule #>> '{}')::jsonb->'electronic' || '{"cold_named":"ask_once","cold_role":"ask_once","cold_individual":"ask_once"}')`;
  const throughFennec = async () => {
    await reportToFennec(db);
    await readFennec(db);
  };
  beforeEach(async () => {
    parts.contactId = ana;
    await db.execute(sql`UPDATE enrolments SET state = 'finished'`);
  });

  it("on the list they are left out, and taken off by a manager they are not", async () => {
    expect(await admits()).toBe("in");
    await leaveAlone(db, manager, { contactId: ana });
    expect(await admits()).toBe(ADMIT_WORDS.doNotMail(NAME));
    await removeSuppression(db, manager, ANA, "screen");
    expect(await admits()).toBe("in");
  });

  it("the same when Fennec held it and let it go because the manager asked", async () => {
    await leaveAlone(db, manager, { contactId: ana });
    await throughFennec();
    await removeSuppression(db, manager, ANA, "screen");
    expect(await admits()).toBe(ADMIT_WORDS.doNotMail(NAME));
    await throughFennec();
    expect([await entry(), await admits()]).toEqual([null, "in"]);
  });

  it("not when Fennec cleared its own flag, when they signed up again, or when an agent took them off", async () => {
    fennec.put({ id: "con_ana", unsubscribedAt: new Date().toISOString() });
    await readFennec(db);
    fennec.put({ id: "con_ana", unsubscribedAt: null });
    await readFennec(db);
    expect([await entry(), await admits()]).toEqual([null, ADMIT_WORDS.cameOffDoNotMail(NAME)]);
    await leaveAlone(db, manager, { contactId: ana });
    await takeOffList(db, ANA, null);
    expect(await admits()).toBe(ADMIT_WORDS.cameOffDoNotMail(NAME));
    const [agent] = await db.insert(users).values({ id: "usr_agent", email: "agent@larkmoor.test", name: "Agent", role: "admin", kind: "agent" }).returning();
    await leaveAlone(db, manager, { contactId: ana });
    await removeSuppression(db, agent!, ANA, "tool");
    expect([await entry(), await admits()]).toEqual([null, ADMIT_WORDS.cameOffDoNotMail(NAME)]);
  });

  it("their No to the ask goes with it: they may be asked once more, and a new No stands", async () => {
    await askFirst();
    await db.execute(sql`INSERT INTO enrolment_steps (id, enrolment_id, step_id, kind, state, due_at, done_at) VALUES ('ens_1', 'enr_spring00001', 'stp_1', 'email', 'sent', now() - interval '40 days', now() - interval '40 days')`);
    await db.execute(sql`UPDATE enrolments SET frozen = '{"decision":"ask_once"}' WHERE id = 'enr_spring00001'`);
    await answerAsk(db, parts, "no", { browser: null });
    await removeSuppression(db, manager, ANA, "screen");
    expect([await admits(), await askState(db, ana)]).toEqual(["asks first", null]);
    await answerAsk(db, parts, "no", { browser: null });
    expect(await admits()).toBe(ADMIT_WORDS.doNotMail(NAME));
    await takeOffList(db, ANA, null);
    expect(await askState(db, ana)).toMatchObject({ closed: "refused" });
  });

  it("a No nobody lifted stays: a bounce taken off, or outreach stopped at their request", async () => {
    await askFirst();
    await suppressAddresses(db, [{ normalizedEmail: ANA, reason: "bounced", source: "provider" }]);
    await answerAsk(db, parts, "no", { browser: null });
    await removeSuppression(db, manager, ANA, "screen");
    expect(await admits()).toBe(ADMIT_WORDS.saidNo(NAME, "refused"));
    await recordAgreement(db, manager, "screen", { contactId: ana, channel: "outreach", said: "Yes, on the phone" });
    await withdrawAgreement(db, { userId: manager.id, via: "screen" }, { contactId: ana, channel: "outreach", source: "person" });
    await leaveAlone(db, manager, { contactId: ana });
    await removeSuppression(db, manager, ANA, "screen");
    expect(await admits()).toBe(ADMIT_WORDS.saidNo(NAME, "withdrawn"));
  });

  it("an ask sent after a lift still closes when nobody answers it", async () => {
    await askFirst();
    await answerAsk(db, parts, "no", { browser: null });
    await removeSuppression(db, manager, ANA, "screen");
    await db.execute(sql`UPDATE enrolments SET state = 'active', frozen = '{"decision":"ask_once"}' WHERE id = 'enr_autumn00001'`);
    await db.execute(sql`INSERT INTO enrolment_steps (id, enrolment_id, step_id, kind, state, due_at, done_at) VALUES ('ens_2', 'enr_autumn00001', 'stp_1', 'email', 'sent', now(), now())`);
    expect(await closeUnansweredAsks(db, new Date(Date.now() + 31 * 86_400_000))).toEqual(["enr_autumn00001"]);
  });
});
