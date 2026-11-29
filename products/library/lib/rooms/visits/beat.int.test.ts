/**
 * The old data room's `test/tracking.test.mjs` (`sales/data-room`, f672df8fb): its twenty cases, one for
 * one, ported onto Library (docs/visits.md has the table). The counting cases run unchanged. Where the old
 * room wrote to Fennec and Slack, Library writes to its owner's inbox, mail and Slack (the room's alerts;
 * Fennec's timeline is WS12's, on the same two moments), so each write-back case is held against those:
 * the same rule, the outward write that Library makes. Mail and Slack are stand-ins on local ports.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { randomId } from "@codefox/shared/ids/index.ts";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { visitSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { invitees, jobOutbox, notifications, roomEvents, roomQuestions, visits } from "@/lib/db/schema";
import { deliveryOutbox } from "@/lib/outbox/jobs";
import { alertJobs, deliver, dueNow, post, readFor, seedVisitWorld, stand, type Clock, type Stand, type VisitWorld } from "@/lib/test/visits";
import { visitOpened } from "./alerts";
import { endVisits } from "./sweep";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
  process.env.SLACK_BOT_TOKEN = "xoxb-test-not-a-token";
  process.env.LIBRARY_ROOM_TIME_ZONE = "Africa/Johannesburg";
});

const db = () => getDb();
const MIN = 60_000;
const visit = async (id: string) => (await db().select().from(visits).where(eq(visits.id, id)))[0]!;
const inbox = (w: VisitWorld) => db().select().from(notifications).where(eq(notifications.roomId, w.roomId));
const slackTo = (s: Stand, w: VisitWorld) => s.got.filter((r) => r.channel === w.channel);
const mailTo = (s: Stand, w: VisitWorld) => s.got.filter((r) => r.to?.includes(w.owner.email));

let mail: Stand;
let slack: Stand;
let w: VisitWorld;
let clock: Clock;

beforeAll(async () => {
  mail = await stand("resend");
  slack = await stand("slack");
});
afterAll(async () => {
  await mail.close();
  await slack.close();
});
beforeEach(async () => {
  mail.failing = () => false;
  slack.failing = () => false;
  w = await seedVisitWorld();
  clock = { t: Date.now() };
});

const W = () => w.tokens.willem;
const Z = () => w.tokens.zia;

/** Seconds between now and a job's next try. */
const waitOf = async (id: string) => {
  const [row] = (await db().execute(sql`SELECT EXTRACT(EPOCH FROM (run_at - now()))::int AS s FROM job_outbox WHERE id = ${id}`)) as unknown as Array<{ s: number }>;
  return row!.s;
};

// ---------------------------------------------------------------- 1. backoff
describe("1. an outage", () => {
  it("1. a Slack outage backs off 2, 4, 8 … minutes (the suite's queue), not a try on every pass, and the next success sends it", async () => {
    slack.failing = () => true;
    await readFor(w, clock, W(), { seconds: 30 });
    await deliver(mail, slack);
    const [job] = await alertJobs(w, "slack");
    expect(job!.status).toBe("failed");
    // Twenty passes of the lane with nothing due: no further tries.
    for (let i = 0; i < 20; i++) await deliver(mail, slack);
    expect(slackTo(slack, w)).toHaveLength(1);
    const waits: number[] = [await waitOf(job!.id)];
    for (let i = 0; i < 2; i++) {
      await dueNow(job!.id);
      await deliver(mail, slack);
      waits.push(await waitOf(job!.id));
    }
    expect(waits.map((s) => Math.round(s / 60))).toEqual([2, 4, 8]);
    expect(slackTo(slack, w)).toHaveLength(3);
    // Slack comes back: the scheduled retry lands.
    slack.failing = () => false;
    await dueNow(job!.id);
    await deliver(mail, slack);
    expect((await alertJobs(w, "slack"))[0]!.status).toBe("done");
    expect(slackTo(slack, w)).toHaveLength(4);
    expect(slackTo(slack, w).at(-1)!.text).toMatch(/opened \*Apex Rigging: the proposal\* for the first time/);
  });

  it("1. when one alert gets through, every alert waiting on a backoff is tried at once", async () => {
    slack.failing = () => true;
    await readFor(w, clock, W(), { seconds: 30 });
    await deliver(mail, slack);
    const [willem] = await alertJobs(w, "slack");
    expect(await waitOf(willem!.id)).toBeGreaterThan(60);
    slack.failing = () => false;
    await readFor(w, clock, Z(), { seconds: 30 }); // a new reader's alert goes through…
    await deliver(mail, slack);
    const texts = slackTo(slack, w).filter((r) => !slack.failing(r)).map((r) => r.text);
    expect(texts.filter((t) => /Zia Kruger/.test(t!))).toHaveLength(1);
    expect(texts.filter((t) => /Willem Steyn/.test(t!)), "…and Willem's follows straight after").toHaveLength(2);
    expect((await alertJobs(w, "slack")).map((j) => j.status)).toEqual(["done", "done"]);
  });

  it("1. an alert still failing on its last try is given up, and nothing more is sent on its own", async () => {
    mail.failing = (r) => !!r.to?.includes(w.owner.email);
    await readFor(w, clock, W(), { seconds: 30 });
    const [job] = await alertJobs(w, "email");
    await db().update(jobOutbox).set({ maxAttempts: 3 }).where(eq(jobOutbox.id, job!.id));
    for (let i = 0; i < 3; i++) {
      await dueNow(job!.id);
      await deliver(mail, slack);
    }
    expect((await alertJobs(w, "email"))[0]!.status).toBe("dead");
    const n = mailTo(mail, w).length;
    mail.failing = () => false;
    await dueNow(job!.id);
    await deliver(mail, slack);
    expect(mailTo(mail, w), "given up: nothing more is sent on its own").toHaveLength(n);
  });

  it("1. an operator's retry queues a given-up alert again, and it carries its first try's key, so it is one mail", async () => {
    mail.failing = (r) => !!r.to?.includes(w.owner.email);
    await readFor(w, clock, W(), { seconds: 30 });
    const [job] = await alertJobs(w, "email");
    await db().update(jobOutbox).set({ maxAttempts: 1 }).where(eq(jobOutbox.id, job!.id));
    await deliver(mail, slack);
    expect((await alertJobs(w, "email"))[0]!.status).toBe("dead");
    mail.failing = () => false;
    expect(await deliveryOutbox.retryJob(db(), job!.id)).toBe(true);
    await deliver(mail, slack);
    const tries = mailTo(mail, w);
    expect(tries).toHaveLength(2);
    expect(new Set(tries.map((t) => t.key))).toEqual(new Set([job!.id]));
    expect((await alertJobs(w, "email"))[0]!.status).toBe("done");
  });
});

// --------------------------------------------------------- 2. idempotent add
it("2. an alert written again for the same visit (a retried call) is adopted, not told twice", async () => {
  const sid = await readFor(w, clock, W(), { seconds: 30 });
  const v = await visit(sid);
  const [invitee] = await db().select().from(invitees).where(eq(invitees.id, w.inviteeIds.willem));
  const room = (await db().select().from(schema.rooms).where(eq(schema.rooms.id, w.roomId)))[0]!;
  await db().transaction((tx) => visitOpened(tx, { room, invitee: { ...invitee!, alertedAt: null }, visit: v, now: new Date(clock.t) }));
  expect(await inbox(w)).toHaveLength(1);
  expect(await alertJobs(w, "email")).toHaveLength(1);
  expect(await alertJobs(w, "slack")).toHaveLength(1);
  await deliver(mail, slack);
  expect(mailTo(mail, w)).toHaveLength(1);
  expect(slackTo(slack, w)).toHaveLength(1);
});

// ------------------------------------------------------------- 3. scanners
describe("3. scanners and people", () => {
  it("3. a visit under 10 counted seconds sends nothing to anyone, and is marked so when it ends", async () => {
    const sid = await readFor(w, clock, W(), { seconds: 9 });
    expect(await inbox(w)).toEqual([]);
    clock.t += 11 * MIN;
    await endVisits(db(), new Date(clock.t));
    expect(await inbox(w)).toEqual([]);
    expect(await alertJobs(w, "email")).toEqual([]);
    expect((await visit(sid)).quiet).toMatch(/under 10 s/);
    expect((await db().select().from(invitees).where(eq(invitees.id, w.inviteeIds.willem)))[0]!.alertedAt, "the first-open alert is still to come").toBeNull();
    // The same reader back within 30 minutes and reading: the visit continues, and is now told.
    expect(await readFor(w, clock, W(), { seconds: 15 })).toBe(sid);
    expect((await visit(sid)).quiet).toBeNull();
    const told = await inbox(w);
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toBe("Willem Steyn opened Apex Rigging: the proposal for the first time");
    await deliver(mail, slack);
    expect(slackTo(slack, w)).toHaveLength(1);
    expect(slackTo(slack, w)[0]!.text).toMatch(/opened \*Apex Rigging: the proposal\* for the first time/);
    expect(mailTo(mail, w)).toHaveLength(1);
  });

  it("3. a question is a human act: it reaches the owner however little was read", async () => {
    const { sid } = await post(clock, W(), "open", { item: w.items.who });
    await post(clock, W(), "ask", { sid, item: w.items.who, section: "intro", body: "Who owns the code?" });
    await deliver(mail, slack);
    expect((await inbox(w)).map((n) => n.kind)).toEqual(["room.question"]);
    expect(slackTo(slack, w)[0]!.text).toMatch(/asked on \*Who we are › Introduction\*/);
    expect(mailTo(mail, w)[0]!.subject).toBe("Willem Steyn asked a question in Apex Rigging: the proposal");
  });
});

// ------------------------------------------------------------ 4. two tabs
it("4. every tab of one person is one visit, and their beats together never beat the wall clock", async () => {
  // Three tabs: none knows another's visit id (a noopener tab has an empty sessionStorage).
  const a = (await post(clock, W(), "open", { item: w.items.home })).sid;
  const b = (await post(clock, W(), "open", { item: w.items.who })).sid;
  const c = (await post(clock, W(), "open", { sid: "s_AAAAAAAAAAAAAAAAAAAAAA", item: w.items.forApex })).sid;
  expect(b).toBe(a);
  expect(c).toBe(a);
  // All three visible and beating 15 s every 15 s, staggered by 5 s, for 60 s of wall time.
  let counted = 0;
  for (let i = 0; i < 12; i++) {
    clock.t += 5_000;
    const item = [w.items.home, w.items.who, w.items.forApex][i % 3];
    counted += Number((await post(clock, W(), "beat", { sid: a, item, active: 15, sections: {} })).counted);
  }
  expect(counted).toBeLessThanOrEqual(60 + 5);
  expect(await db().select().from(visits).where(eq(visits.inviteeId, w.inviteeIds.willem))).toHaveLength(1);
  expect(await inbox(w), "one alert").toHaveLength(1);
});

// ----------------------------------------------- 6. asks and opens vs beats
it("6. a question or a page open between two beats never shortens the second one", async () => {
  const { sid } = await post(clock, W(), "open", { item: w.items.who });
  clock.t += 15_000;
  expect((await post(clock, W(), "beat", { sid, item: w.items.who, active: 15 })).counted).toBe(15);
  clock.t += 7_000;
  await post(clock, W(), "ask", { sid, item: w.items.who, body: "A question 8 s before the beat" });
  clock.t += 8_000;
  expect((await post(clock, W(), "beat", { sid, item: w.items.who, active: 15 })).counted).toBe(15);
  // Navigation: the next page's open lands before the old page's beacon.
  clock.t += 10_000;
  await post(clock, W(), "open", { sid, item: w.items.forApex });
  clock.t += 200;
  expect((await post(clock, W(), "beat", { sid, item: w.items.who, active: 10, final: true })).counted).toBe(10);
});

// -------------------------------------------- 7. the entry it rewrites, gone
it("7. a visit's entry its owner cleared stays cleared: the next rewrite finds nothing, records no error, and a question is still told", async () => {
  const sid = await readFor(w, clock, W(), { seconds: 15 });
  await db().delete(notifications).where(eq(notifications.roomId, w.roomId));
  await readFor(w, clock, W(), { sid, seconds: 4 * 60 });
  expect(await inbox(w)).toEqual([]);
  expect((await visit(sid)).progressAt!.getTime()).toBeGreaterThan((await visit(sid)).openedAt!.getTime());
  await post(clock, W(), "ask", { sid, item: w.items.who, body: "Still there?" });
  expect((await inbox(w)).map((n) => n.kind)).toEqual(["room.question"]);
});

// ------------------------------------------- 8. progress, and the beacon
describe("8. progress and leaving", () => {
  it("8. while reading, the visit's inbox entry is rewritten with its progress at most every 3 minutes", async () => {
    const sid = await readFor(w, clock, W(), { seconds: 15 });
    const [entry] = await inbox(w);
    const seen = new Set<number>([entry!.updatedAt.getTime()]);
    // Eight minutes, a beat every 15 s, the entry read after each.
    const item = w.items.who;
    await post(clock, W(), "open", { sid, item });
    for (let left = 8 * 60; left > 0; left -= 15) {
      clock.t += 15_000;
      await post(clock, W(), "beat", { sid, item, active: 15, sections: { "what-we-do": 15 }, depth: 1 });
      seen.add((await inbox(w))[0]!.updatedAt.getTime());
    }
    expect(seen.size - 1, "at 3 and 6 minutes, not on each of 32 beats").toBe(2);
    const body = (await inbox(w))[0]!.body!;
    expect(body).toMatch(/^Opened Apex Rigging: the proposal at \d\d:\d\d SAST on .* \(Safari on macOS\), starting on Who we are\.\n/);
    expect(body).toMatch(/So far, as of \d\d:\d\d: 6 min across 1 item:\n- Who we are: 6 min, 1 of 3 sections, 100% down the page \(most on: What we do\)/);
  });

  it("8. the leaving beacon ends the visit two minutes later; a next page open keeps it going", async () => {
    const sid = await readFor(w, clock, W(), { seconds: 30 });
    // Navigation: beacon, then the next page's open, both within a second.
    clock.t += 500;
    await post(clock, W(), "beat", { sid, item: w.items.who, active: 0.5, final: true });
    await post(clock, W(), "open", { sid, item: w.items.forApex });
    clock.t += 3 * MIN;
    expect(await endVisits(db(), new Date(clock.t)), "not over: the reader moved to the next page").toBe(0);
    // The old page's beacon landing after the new page's open does not end it either.
    await post(clock, W(), "beat", { sid, item: w.items.who, active: 0, final: true });
    clock.t += 3 * MIN;
    expect(await endVisits(db(), new Date(clock.t)), "a late beacon from the page before").toBe(0);
    // Leaving: the beacon and nothing after it.
    await post(clock, W(), "beat", { sid, item: w.items.forApex, active: 0, final: true });
    clock.t += 90_000;
    expect(await endVisits(db(), new Date(clock.t)), "within the grace").toBe(0);
    clock.t += 40_000;
    expect(await endVisits(db(), new Date(clock.t)), "two minutes after the beacon, not ten").toBe(1);
    expect((await inbox(w))[0]!.body).toMatch(/\nRead for 30 s across 1 item:\n/);
  });

  it("8. a leaving beacon with no visit to continue does not start one", async () => {
    const r = await post(clock, W(), "beat", { item: w.items.home, active: 3, final: true });
    expect(r.counted).toBe(0);
    expect(await db().select().from(visits).where(eq(visits.inviteeId, w.inviteeIds.willem))).toEqual([]);
  });
});

// ---------------------------------------------------------------- 9. times
it("9. the summary says SAST (the operator's zone), and a visit across midnight names both days", async () => {
  clock.t = Date.parse("2026-10-05T21:55:00Z"); // 23:55 SAST
  const sid = await readFor(w, clock, W(), { seconds: 12 * 60 });
  clock.t += 11 * MIN;
  await endVisits(db(), new Date(clock.t));
  const [entry] = (await inbox(w)).filter((n) => n.visitId === sid);
  expect(entry!.body).toMatch(/^Mon, 5 Oct 2026, 23:55 to Tue, 6 Oct 2026, 00:07 SAST \(Safari on macOS\)\./);
  expect(entry!.body).not.toMatch(/GMT\+2/);
  expect(visitSettings().timeZone).toBe("Africa/Johannesburg");
});

// ----------------------------------------------------------- edge cases
describe("edge cases", () => {
  it("edge: a visit resumed within 30 minutes continues the same entry; after that it is a new one", async () => {
    const sid = await readFor(w, clock, W(), { seconds: 60 });
    clock.t += 11 * MIN;
    await endVisits(db(), new Date(clock.t));
    expect((await inbox(w))[0]!.body).toMatch(/Read for 1 min across 1 item/);
    // A phone waking up 25 minutes later: a fresh page, no stored visit id.
    clock.t += 14 * MIN;
    expect(await readFor(w, clock, W(), { item: w.items.forApex, seconds: 60 }), "the same visit").toBe(sid);
    expect(await db().select().from(roomEvents).where(and(eq(roomEvents.visitId, sid), eq(roomEvents.kind, "end"))), "its earlier end is withdrawn").toEqual([]);
    clock.t += 11 * MIN;
    await endVisits(db(), new Date(clock.t));
    expect(await inbox(w), "still one entry").toHaveLength(1);
    expect((await inbox(w))[0]!.body).toMatch(/Read for 2 min across 2 items/);
    await deliver(mail, slack);
    expect(slackTo(slack, w), "one first-open alert").toHaveLength(1);
    clock.t += 31 * MIN;
    expect(await readFor(w, clock, W(), { seconds: 15 })).not.toBe(sid);
    const entries = await inbox(w);
    expect(entries.map((n) => n.title).sort(), "a later visit is someone reading now, not a first open").toEqual(["Willem Steyn is reading Apex Rigging: the proposal", "Willem Steyn opened Apex Rigging: the proposal for the first time"]);
  });

  it("edge: a question tells the room's owner where it was asked and whom to reply to", async () => {
    clock.t = Date.parse("2026-10-05T12:00:00Z"); // 14:00 SAST
    const sid = await readFor(w, clock, W(), { seconds: 30 });
    await post(clock, W(), "ask", { sid, item: w.items.who, section: "what-we-do", body: "Can you start in November?" });
    const [q] = (await inbox(w)).filter((n) => n.kind === "room.question");
    expect(q!.userId).toBe(w.owner.id);
    expect(q!.body).toBe('"Can you start in November?"\n\nAsked on Who we are › What we do. Reply to willem@apex.test.');
    const mailJob = (await alertJobs(w, "email")).find((j) => String(j.payload.title).includes("asked"));
    expect(mailJob!.payload.body).toBe(q!.body);
    const slackJob = (await alertJobs(w, "slack")).find((j) => String(j.payload.text).includes("asked"));
    expect(slackJob!.payload.text).toMatch(/^\*Willem Steyn\* \(Apex Rigging\) asked on \*Who we are › What we do\*:\n>Can you start in November\?\nReply to willem@apex\.test\. </);
    // Asked from somewhere the room does not have: the home.
    await post(clock, W(), "ask", { sid, item: "rit_nothere", body: "And on the room?" });
    const asked = await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId));
    expect(asked.map((x) => x.itemKey).sort()).toEqual(["_home", w.items.who].sort());
  });

  it("edge: a question's mail retried after a failure is sent with the same key, and is one entry in the inbox", async () => {
    let first = true;
    mail.failing = (r) => {
      if (!r.to?.includes(w.owner.email) || !/asked/.test(r.subject ?? "")) return false;
      const f = first;
      first = false;
      return f;
    };
    const sid = await readFor(w, clock, W(), { seconds: 15 });
    await post(clock, W(), "ask", { sid, item: w.items.who, body: "Once only?" });
    await deliver(mail, slack);
    const job = (await alertJobs(w, "email")).find((j) => String(j.payload.title).includes("asked"))!;
    await dueNow(job.id);
    await deliver(mail, slack);
    const tries = mailTo(mail, w).filter((m) => /asked/.test(m.subject!));
    expect(tries).toHaveLength(2);
    expect(tries[0]!.key).toBe(tries[1]!.key);
    expect((await inbox(w)).filter((n) => n.kind === "room.question")).toHaveLength(1);
    expect((await db().select().from(jobOutbox).where(eq(jobOutbox.id, job.id)))[0]!.status).toBe("done");
  });

  it("edge: a preview link never alerts anyone", async () => {
    await db().update(invitees).set({ role: "Preview" }).where(eq(invitees.id, w.inviteeIds.willem));
    const sid = await readFor(w, clock, W(), { seconds: 60 });
    await post(clock, W(), "ask", { sid, item: w.items.who, body: "Testing the form" });
    clock.t += 11 * MIN;
    await endVisits(db(), new Date(clock.t));
    expect(await inbox(w)).toEqual([]);
    expect(await alertJobs(w, "email")).toEqual([]);
    expect(await alertJobs(w, "slack")).toEqual([]);
    expect((await visit(sid)).quiet).toMatch(/preview/);
    expect(await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId)), "the question is still kept").toHaveLength(1);
  });

  it("edge: an alert the lane first tries more than a day after it happened is not sent; one already retrying is late, not stale", async () => {
    // Willem read 36 hours ago, while the lane was off; Zia reads now.
    const now = clock.t;
    clock.t = now - 36 * 60 * MIN;
    await readFor(w, clock, W(), { seconds: 60 });
    clock.t = now;
    await readFor(w, clock, Z(), { seconds: 60 });
    await deliver(mail, slack);
    expect(slackTo(slack, w).map((r) => r.text!.split(" ")[0])).toEqual(["*Zia"]);
    expect(mailTo(mail, w).map((m) => m.subject)).toEqual(["Zia Kruger opened Apex Rigging: the proposal for the first time"]);
    expect((await alertJobs(w, "slack")).map((j) => j.status)).toEqual(["done", "done"]);
    // A day-old alert whose first try failed and is being retried is sent.
    const [old] = await alertJobs(w, "slack");
    await db().update(jobOutbox).set({ status: "failed", attempts: 1, payload: { ...old!.payload, at: new Date(now - 36 * 60 * MIN).toISOString() } }).where(eq(jobOutbox.id, old!.id));
    await dueNow(old!.id);
    await deliver(mail, slack);
    expect(slackTo(slack, w)).toHaveLength(2);
  });
});

// ------------------------------------------------------------- migration
describe("migration", () => {
  const name = `library_visits_mig_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
  let client: ReturnType<typeof postgres>;
  afterAll(async () => {
    await client?.end();
    await db().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
  });

  it("migration: a database from before visits gains its tables and keeps its rows; someone seen before counts as alerted", async () => {
    await db().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "..", "..", "db", "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0024")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`
      INSERT INTO organisations (id, domain, name) VALUES ('org_mig', 'mig.test', 'Mig');
      INSERT INTO users (id, organisation_id, email, name, role) VALUES ('usr_mig', 'org_mig', 'a@mig.test', 'A', 'admin');
      INSERT INTO spaces (id, organisation_id, kind, slug, name, visibility, created_channel) VALUES ('spc_mig', 'org_mig', 'client', 'apex', 'Apex', 'private', 'editor');
      INSERT INTO rooms (id, organisation_id, space_id, name, preset, owner_id, created_by) VALUES ('rom_mig', 'org_mig', 'spc_mig', 'Apex', 'deal', 'usr_mig', 'usr_mig');
      INSERT INTO invitees (id, organisation_id, room_id, token_hash, name, email, first_seen_at) VALUES ('inv_seen', 'org_mig', 'rom_mig', '${"a".repeat(64)}', 'Seen', 'seen@apex.test', '2026-10-01T10:00:00Z');
      INSERT INTO invitees (id, organisation_id, room_id, token_hash, name, email) VALUES ('inv_new', 'org_mig', 'rom_mig', '${"b".repeat(64)}', 'New', 'new@apex.test');
    `);
    for (const f of files.filter((f) => f >= "0024")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    const fresh = drizzle(client, { schema });
    const rows = await fresh.select({ id: invitees.id, alertedAt: invitees.alertedAt, firstSeenAt: invitees.firstSeenAt }).from(invitees);
    expect(rows.find((r) => r.id === "inv_seen")!.alertedAt?.toISOString(), "already alerted under the old code").toBe("2026-10-01T10:00:00.000Z");
    expect(rows.find((r) => r.id === "inv_new")!.alertedAt).toBeNull();
    const [room] = await fresh.select({ kinds: schema.rooms.alertKinds, channel: schema.rooms.slackChannel }).from(schema.rooms);
    expect(room).toEqual({ kinds: ["opened", "reading", "question"], channel: null });
    expect(await fresh.select().from(visits)).toEqual([]);
  });
});
