import { afterAll, beforeEach, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "growth-feed-secret-0123456789abcdef-01";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { sql } = await import("drizzle-orm");
const { resetDb, closeOwner } = await import("@/lib/test/db");
const { closeDb, getDb } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema");
const { suppressAddresses, takeOffList } = await import("./suppressions");
const { keepErasedNoes } = await import("./erased-noes");
const { doNotContactAnswerSchema } = await import("@codefox/shared/contracts/do-not-contact.ts");
const { doNotContactRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "growth", SECRET);

const db = getDb();
const ask = (secret?: string) => admin(doNotContactRead, {}, secret);
const read = async () => doNotContactAnswerSchema.parse(await (await ask()).json());
const email = (who: string) => `${who}@fallow.test`;
const person = (who: string) => db.execute(sql`INSERT INTO contacts (id, email, normalized_email, source) VALUES (${`con_${who}`}, ${email(who)}, ${email(who)}, 'added')`);
const said = (who: string, channel: string, state: string, at: string, source = "ask_page") =>
  db.execute(sql`INSERT INTO channel_permissions (id, contact_id, channel, state, source, wording, at) VALUES (${`chp_${who}_${channel}_${state}`}, ${`con_${who}`}, ${channel}, ${state}, ${source}, 'May we write?', ${at})`);
const stopped = (who: string, at: string) => db.execute(sql`
  INSERT INTO enrolments (id, sequence_id, version_id, contact_id, state, stop_reason, stopped_at, stopped_via, basis, region, rule_version_id, address_kind, subscriber, entered_via)
  SELECT ${`enr_${who}`}, 'seq_spring', 'sqv_spring', ${`con_${who}`}, 'stopped', 'opted_out', ${at}, 'system', 'cold', 'GB', id, 'named', 'corporate', 'screen' FROM outreach_rule_versions LIMIT 1`);

beforeEach(async () => {
  await resetDb();
  await db.insert(users).values({ id: "usr_tamsin", email: "tamsin@larkmoor.test", name: "Tamsin Reed", role: "admin" });
});
afterAll(async () => { await closeOwner(); await closeDb(); });

it("refuses a request Admin did not sign", async () => {
  expect((await ask("another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("the do-not-mail list is all email, with why, who and what was taken off", async () => {
  await suppressAddresses(db, [
    { normalizedEmail: email("ana"), reason: "unsubscribed", source: "contact" },
    { normalizedEmail: email("ben"), reason: "manual", source: "member", by: "usr_tamsin" },
    { normalizedEmail: email("cal"), reason: "manual", source: "import" },
    { normalizedEmail: email("dee"), reason: "fennec", source: "fennec" },
    { normalizedEmail: email("eli"), reason: "bounced", source: "provider" },
  ]);
  await takeOffList(db, email("eli"), null);
  const { entries, total } = await read();
  expect(total).toBe(5);
  const of = (who: string) => entries.find((e) => e.address === email(who));
  const all = { channels: ["email.marketing", "email.direct"], scope: { kind: "company", name: null } };
  expect(of("ana")).toMatchObject({ ...all, reason: "asked", from: null, liftedAt: null });
  expect(of("ben")).toMatchObject({ ...all, reason: "colleague", recordedBy: "Tamsin Reed" });
  expect(of("cal")).toMatchObject({ reason: "import" });
  expect(of("dee")).toMatchObject({ reason: "unknown", from: "fennec" });
  expect(entries.at(-1)).toMatchObject({ address: email("eli"), reason: "bounced" });
  expect(of("eli")!.liftedAt).not.toBeNull();
});

it("a no to one channel is that channel's, the newest answer counts, and a stop in one sequence is that sequence's", async () => {
  for (const who of ["ana", "ben", "cal", "dee"]) await person(who);
  await said("ana", "outreach", "refused", "2026-12-01T10:00:00Z");
  await said("ben", "whatsapp", "granted", "2026-12-01T10:00:00Z");
  await said("ben", "whatsapp", "withdrawn", "2026-12-02T10:00:00Z", "culpeo");
  await said("cal", "outreach", "refused", "2026-12-01T10:00:00Z");
  await said("cal", "outreach", "granted", "2026-12-02T10:00:00Z", "person");
  await db.execute(sql`INSERT INTO sequences (id, name, time_zone) VALUES ('seq_spring', 'Spring', 'UTC')`);
  await db.execute(sql`INSERT INTO sequence_versions (id, sequence_id, number, state, definition, fingerprint) VALUES ('sqv_spring', 'seq_spring', 1, 'live', '{}', ${"0".repeat(64)})`);
  await stopped("dee", "2026-12-03T10:00:00Z");
  await stopped("ana", "2026-12-01T10:00:00Z");
  expect((await read()).entries).toMatchObject([
    { address: email("dee"), channels: ["email.direct"], scope: { kind: "sequence", name: "Spring" }, reason: "asked" },
    { address: email("ben"), channels: ["whatsapp"], scope: { kind: "company" }, from: "communications" },
    { address: email("ana"), channels: ["email.direct"], scope: { kind: "company" }, reason: "asked" },
  ]);
});

it("a no AI read is told as AI's reading, on the list and from before it stopped all email", async () => {
  for (const who of ["ana", "ben", "cal"]) await person(who);
  await suppressAddresses(db, [{ normalizedEmail: email("ana"), reason: "unsubscribed", source: "outreach", note: "AI read their reply to a sales email as a no" }]);
  await db.execute(sql`INSERT INTO sequences (id, name, time_zone) VALUES ('seq_spring', 'Spring', 'UTC')`);
  await db.execute(sql`INSERT INTO sequence_versions (id, sequence_id, number, state, definition, fingerprint) VALUES ('sqv_spring', 'seq_spring', 1, 'live', '{}', ${"0".repeat(64)})`);
  for (const who of ["ana", "ben", "cal"]) {
    await stopped(who, "2026-12-03T10:00:00Z");
    await db.execute(sql`INSERT INTO outreach_messages (id, enrolment_id, contact_id, direction, kind, label, labelled_by, at)
      VALUES (${`oms_${who}`}, ${`enr_${who}`}, ${`con_${who}`}, 'in', 'reply', ${who === "cal" ? "not_now" : "left_alone"}, 'studio', '2026-12-03T10:00:00Z')`);
  }
  await db.execute(sql`UPDATE enrolments SET stop_reason = 'replied'`);
  await db.execute(sql`UPDATE enrolments SET state = 'finished', stop_reason = NULL, stopped_at = NULL WHERE contact_id = 'con_ben'`);
  expect((await read()).entries).toMatchObject([
    { address: email("ana"), channels: ["email.marketing", "email.direct"], scope: { kind: "company" }, reason: "read_by_ai", recordedBy: null },
    { address: email("ben"), channels: ["email.direct"], scope: { kind: "sequence", name: "Spring" }, reason: "read_by_ai" },
  ]);
});

it("a stop nobody confirmed was theirs says so, until a person confirms it", async () => {
  for (const who of ["ana", "ben"]) await person(who);
  await db.execute(sql`INSERT INTO sequences (id, name, time_zone) VALUES ('seq_spring', 'Spring', 'UTC')`);
  await db.execute(sql`INSERT INTO sequence_versions (id, sequence_id, number, state, definition, fingerprint) VALUES ('sqv_spring', 'seq_spring', 1, 'live', '{}', ${"0".repeat(64)})`);
  await stopped("ana", "2026-12-03T10:00:00Z");
  await db.execute(sql`INSERT INTO outreach_messages (id, enrolment_id, contact_id, direction, kind, unverified, from_address, at) VALUES
    ('oms_ana', 'enr_ana', 'con_ana', 'in', 'stop_request', true, ${email("ana")}, '2026-12-03T10:00:00Z'),
    ('oms_ben', NULL, NULL, 'in', 'stop_request', true, ${email("ben")}, '2026-12-02T10:00:00Z')`);
  const part = { channels: ["email.direct"], reason: "unverified", recordedBy: null };
  const entries = (await read()).entries;
  expect(entries).toMatchObject([
    { address: email("ana"), ...part, scope: { kind: "sequence", name: "Spring" } },
    { address: email("ben"), ...part, scope: { kind: "sequence", name: null } },
  ]);
  expect(entries).toHaveLength(2);
  await suppressAddresses(db, [{ normalizedEmail: email("ana"), reason: "unsubscribed", source: "outreach", by: "usr_tamsin" }]);
  expect((await read()).entries.filter((e) => e.address === email("ana"))).toMatchObject([{ channels: ["email.marketing", "email.direct"], reason: "asked", recordedBy: "Tamsin Reed" }]);
});

it("counts what it cannot list", async () => {
  await keepErasedNoes(db, email("gone"), { adsNo: true, joinsStopped: false });
  await db.execute(sql`INSERT INTO outreach_blocked_companies (domain, why) VALUES ('fallow.test', 'asked'), ('rival.test', 'rival')`);
  expect(await read()).toMatchObject({ entries: [], total: 0, unlisted: [{ kind: "companies", count: 1 }, { kind: "erased", count: 1 }] });
});
