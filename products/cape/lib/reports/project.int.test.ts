import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema/admin";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { callEvents } from "@/lib/db/schema/engine";
import { reportDays, reportDirty, reportSlots, reportVisitBuckets, reportVisitFacts } from "@/lib/db/schema/reports";
import { clients, numbers } from "@/lib/db/schema/scope";
import { queues } from "@/lib/db/schema/hold-transfer";
import { persistDelivery } from "@/lib/inbox/persist";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { account, address, callFixture, centreZone, e } from "@/lib/test/calls";
import { staffTenant } from "@/lib/test/staff";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { decide } from "@/lib/engine/decide";
import { ALERT_ITEMS, deriveDirty, intakeEvents, projectorState, projectReports, quarantineCall, rebucketStale, rebuildReports, releaseHeldCalls, retryCall,
  rollupDays, ROLLUPS, unprojectedCalls, type EachItem } from "./project";
import { projectorAlerts } from "./alerts";
import { readReport, type Report } from "./read";
import { addDays, localDateOf, reportWindow } from "./zone";
import { rewriteLog } from "@/lib/test/db";

const requireApiUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser }));
const { GET: reportsRoute } = await import("@/app/api/reports/route");
const { GET: exportRoute } = await import("@/app/api/reports/export.csv/route");

/**
 * Plan 02 P3 — the projector over calls driven through the real engine paths
 * (`lib/test/calls.ts`), and the reports API over its buckets. What it must
 * hold (`02` v4 §10.5, §11):
 *  - every §11.4 row Cape produces lands in its bucket once (MP-1: nothing
 *    counted that is not re-derivable — a rebuild from the log is identical);
 *  - LF-2: a late `queue.left_amended` restates the closed slot it left,
 *    recomputed, never patched; LF-3: past 48 h the whole call's change is
 *    held — never half applied — until an explicit run;
 *  - a projector that stops mid-batch resumes from its watermark; one call
 *    whose derivation fails is retried with backoff and stops nothing, is
 *    alerted once, never pins the lag, and can be quarantined; failing calls
 *    cost the engine at most one lease decision a minute;
 *  - two clients never share a bucket, and a report reads only its viewer's.
 */
const SAST = "Africa/Johannesburg";
const OTHER_LINE = "+27100000002";
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");
let f: Awaited<ReturnType<typeof callFixture>>;
let seq = 0;
const sid = () => "CA" + String(++seq).padStart(32, "0");

/** A verified incoming request to one of our numbers; with the caller confirmed in the room when it is queued. */
async function call(to = address) {
  const callSid = sid();
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: to, From: "+27820000001", Direction: "inbound" }).toString()) });
  const reply = await f.worker.plan(r.inboxId);
  if (reply.status !== "planned") return { status: reply.status, callSid, id: null as string | null, room: null, plan: null };
  await f.conferenceEvent({ FriendlyName: reply.plan.mediaSessionId, CallSid: callSid, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join" });
  return { status: reply.status, callSid, id: reply.plan.interactionId as string | null, room: { FriendlyName: reply.plan.mediaSessionId }, plan: reply.plan };
}
type Call = Awaited<ReturnType<typeof call>>;
const queued = (c: Call) => { if (!c.plan || !c.room) throw new Error(`not queued: ${c.status}`); return c as Call & { plan: NonNullable<Call["plan"]>; room: { FriendlyName: string } }; };
async function waited(c: Call, seconds: number) {
  await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - ${seconds} * interval '1 second' WHERE interaction_id = ${c.id} AND state = 'waiting'`;
}
async function callerLeaves(c: Call) {
  const q = queued(c);
  await f.conferenceEvent({ ...q.room, CallSid: q.callSid, ParticipantLabel: q.plan.legId, StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up" });
}
async function roomEnds(c: Call) { await f.conferenceEvent({ ...queued(c).room, StatusCallbackEvent: "conference-end" }); }
async function hangUp(c: Call) { await callerLeaves(c); await roomEnds(c); await f.callStatus(c.callSid); }
let agentN = 0;
async function answered(c: Call) {
  // The fixture makes a user id from the email's letters: one letter per agent.
  const a = await f.agent(`agent${String.fromCharCode(97 + agentN++)}@calls.test`);
  await f.answer(queued(c) as never, a, "CA" + String(900 + agentN).padStart(32, "9"));
}
async function calendar(kind: "open" | "closed") {
  await db.insert(calendars).values({ id: "cal_calls", tenantId: f.tenantId, name: "Calls", timeZone: SAST,
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" }).onConflictDoNothing();
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE ${SAST}, 'YYYY-MM-DD') AS d`;
  await db.delete(calendarDays).where(eq(calendarDays.id, "cdy_force"));
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_calls", date: today.d, kind, reason: "test" });
}
/** Three days around today in the centre's zone: wide enough for any shifted test time. */
const around = () => { const today = localDateOf(Date.now(), SAST); return reportWindow({ range: "custom", from: addDays(today, -4), to: addDays(today, 1) }, Date.now(), SAST); };
const visitTotals = async () => (await sql<Record<string, number>[]>`SELECT COALESCE(sum(entered),0)::int AS entered, COALESCE(sum(answered),0)::int AS answered,
  COALESCE(sum(sl_met),0)::int AS sl_met, COALESCE(sum(abandoned),0)::int AS abandoned, COALESCE(sum(short_abandoned),0)::int AS short,
  COALESCE(sum(timed_out),0)::int AS timed_out, COALESCE(sum(rejected_empty),0)::int AS rejected_empty, COALESCE(sum(unknown_exit),0)::int AS unknown_exit
  FROM report_visit_buckets`)[0];
/** Every bucket table, as one comparable value. */
async function snapshot() {
  const out: Record<string, unknown> = {};
  for (const t of ["report_visit_buckets", "report_arrival_buckets", "report_contact_buckets", "report_worklist_buckets", "report_first_contact_buckets",
    "report_visit_facts", "report_contact_facts", "report_worklist_facts",
    "report_visit_days", "report_arrival_days", "report_contact_days", "report_worklist_days", "report_first_contact_days",
    "report_agent_facts", "report_cleared_facts", "report_agent_buckets", "report_agent_days", "report_agent_user_days", "report_wakes",
    "report_attempt_facts", "report_attempt_buckets", "report_attempt_days", "report_attempt_campaign_days", "report_attempt_user_days",
    "report_attempt_user_campaign_days", "report_attempt_outcome_days"])
    out[t] = (await sql.unsafe(`SELECT * FROM ${t}`)).map(r => JSON.stringify(Object.entries(r).sort())).sort();
  return out;
}
const lead = { id: "usr_leadxxxxxxxxxxxx", role: "member", teamLead: true };
const admin = { id: "usr_adminxxxxxxxxxxx", role: "admin", teamLead: false };
const agent = { id: "usr_agentxxxxxxxxxxx", role: "member", teamLead: false };
async function as(user: typeof lead) {
  await sql`INSERT INTO users (id, email, name, role, team_lead) VALUES (${user.id}, ${user.id + "@calls.test"}, ${user.id}, ${user.role}, ${user.teamLead})
    ON CONFLICT (id) DO NOTHING`;
  requireApiUser.mockResolvedValue(user);
}
const get = (route: typeof reportsRoute, query = "") => route(new Request(`${e.BASE_URL}/api/reports${query}`, { headers: { "user-agent": "vitest" } }));

beforeEach(async () => {
  f = await callFixture({ staffed: false });
  configureVoicemail(e.BASE_URL);
  requireApiUser.mockReset();
  agentN = 0;
});

describe("plan 02 P3: every §11.4 row Cape produces lands in its bucket, once", () => {
  it("rejected-empty, answered within and after T, abandoned, short, timed-out — and closed hours is an arrival with no visit", async () => {
    const empty = await call(); // nobody logged in (MW-2)
    expect(empty.status).toBe("voicemail");
    await f.callStatus(empty.callSid);
    await staffTenant(f.tenantId);
    const quick = await call(); await answered(quick); await hangUp(quick);
    const slow = await call(); await waited(slow, 25); await answered(slow); await hangUp(slow);
    const gone = await call(); await waited(gone, 10); await hangUp(gone);
    const brief = await call(); await hangUp(brief);
    const timedOut = await call(); await waited(timedOut, 121); await sweepQueueVisits(f.worker.engine);
    await calendar("closed");
    const closed = await call();
    expect(closed.status).toBe("voicemail");
    await f.callStatus(closed.callSid);

    const pass = await projectReports();
    expect(pass.failed).toBe(0);
    expect(await visitTotals()).toEqual({ entered: 6, answered: 2, sl_met: 1, abandoned: 1, short: 1, timed_out: 1, rejected_empty: 1, unknown_exit: 0 });

    const r = await readReport({ clients: ["cli_calls"], window: around() });
    // answered 2 + abandoned 1 + unserved 2; short in neither. "At least": the abandon's wait is an upper bound — it may have been short (review 4a I2).
    expect(r.totals.serviceLevel).toMatchObject({ num: 1, den: 5, bound: "at-least" });
    expect(r.totals.abandonRate).toMatchObject({ num: 1, den: 3, bound: "at-most" }); // the abandon's wait is an upper bound
    expect(r.totals).toMatchObject({ short: 1, unserved: { total: 2, timedOut: 1, rejectedEmpty: 1, unknownExit: 0 }, failure: null });
    expect(r.totals.asa.n).toBe(2);
    expect(r.totals.longestWait.ms).toBeGreaterThanOrEqual(121_000);
    expect(r.arrivals).toEqual({ total: 7, outOfHours: 1 });
    // The timed-out caller is still on the line (sent to voicemail): no contact yet. Six closed: one handled pair, four missed.
    expect(r.contacts.total).toBe(6);
    expect(r.contacts.byOutcome).toMatchObject({ handled: 2, rejected: 1, abandoned: 2, "closed-hours": 1 });
    expect(r.missed).toMatchObject({ total: 4, presented: 4, withheld: 0, voicemails: 0 });
    expect(r.worklist).toMatchObject({ created: 4, done: 0 });
    // QM-3: the queued contacts that closed, each once against its first queue; served = answered.
    expect(r.firstContact).toMatchObject({ contacts: 5, served: 2 });
    expect(r.definitions).toMatchObject({ mixed: false, versions: [{ slThresholdSeconds: 20, shortAbandonSeconds: 5, visits: 6 }] });
    expect(r.quality).toMatchObject({ projectorLagMs: 0, failingItems: 0, bounded: 2 }); // the two abandons
    expect(r.perLine).toEqual([expect.objectContaining({ numberId: "num_calls", label: "Calls" })]);

    // MP-1 / RP-1: forget everything and rebuild from the log — the same facts and buckets.
    const incremental = await snapshot();
    await rebuildReports();
    await projectReports();
    expect(await snapshot()).toEqual(incremental);
  });

  it("projecting again with nothing new changes nothing; a call in progress counts its arrival now and its visit when it leaves", async () => {
    await staffTenant(f.tenantId);
    const c = await call();
    await projectReports();
    const live = await readReport({ clients: ["cli_calls"], window: around() });
    expect(live.arrivals.total).toBe(1);
    expect(live.totals.entered).toBe(0);
    const [before] = await db.select().from(reportSlots);
    await projectReports();
    expect((await db.select().from(reportSlots))[0].version).toBe(before.version);
    await answered(c);
    await projectReports();
    expect(await visitTotals()).toMatchObject({ entered: 1, answered: 1, sl_met: 1 });
    // A slot recomputed with nothing changed under it keeps its version and is never "restated".
    const versions = await db.select().from(reportSlots);
    await sql`UPDATE report_slots SET stale = true, stale_since = clock_timestamp()`;
    expect((await projectReports()).computed).toBe(versions.length);
    const again = await db.select().from(reportSlots);
    expect(again.map(r => [r.slotStart.getTime(), r.version, r.restatedAt])).toEqual(versions.map(r => [r.slotStart.getTime(), r.version, null]));
  });
});

describe("LF-2: a late fact restates the slot it touched — recomputed, never patched", () => {
  it("a late queue.left_amended moves the visit out of the closed slot it left and restates that slot", async () => {
    await staffTenant(f.tenantId);
    const c = await call();
    await roomEnds(c); // nothing showed who ended it: the visit leaves `unknown`
    // That was an hour ago: its slot closed long before the late fact.
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '1 hour', exited_at = exited_at - interval '1 hour' WHERE interaction_id = ${c.id}`;
    await projectReports();
    const [unknownFact] = await db.select().from(reportVisitFacts);
    expect(unknownFact).toMatchObject({ exitReason: "unknown", class: "unserved" });
    const oldSlot = unknownFact.slotStart;
    expect(await visitTotals()).toMatchObject({ entered: 1, unknown_exit: 1, abandoned: 0 });

    await callerLeaves(c); // the caller's hang-up arrives after the close
    expect((await db.select().from(callEvents).where(eq(callEvents.type, "queue.left_amended"))).length).toBe(1);
    await projectReports();
    const [abandonedFact] = await db.select().from(reportVisitFacts);
    expect(abandonedFact).toMatchObject({ exitReason: "abandoned", class: "abandoned", completeness: "bounded" });
    expect(abandonedFact.slotStart.getTime()).not.toBe(oldSlot.getTime());
    expect(await visitTotals()).toMatchObject({ entered: 1, unknown_exit: 0, abandoned: 1 });
    expect(await db.select().from(reportVisitBuckets).where(eq(reportVisitBuckets.slotStart, oldSlot))).toEqual([]);
    const [restated] = await db.select().from(reportSlots).where(eq(reportSlots.slotStart, oldSlot));
    expect(restated).toMatchObject({ stale: false, version: 2 });
    expect(restated.restatedAt).not.toBeNull();
    const r = await readReport({ clients: ["cli_calls"], window: around() });
    expect(r.quality.restatedSlots).toBeGreaterThanOrEqual(1);
    expect(r.slots!.find(slot => slot.start === oldSlot.toISOString())).toMatchObject({ restated: true, entered: 0 });
  });

  it("LF-3 (review 4a I1): a late change reaching a slot published more than 48 h before is held for the whole call — counted once, " +
    "facts and buckets agree, and after the explicit run the running figures equal a full rebuild", async () => {
    await staffTenant(f.tenantId);
    const c = await call();
    await roomEnds(c); // the visit leaves `unknown`…
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '3 days', exited_at = exited_at - interval '3 days' WHERE interaction_id = ${c.id}`;
    await projectReports(); // …three days ago, and that slot is published
    const [{ slotStart: oldSlot }] = await db.select().from(reportVisitFacts);
    await callerLeaves(c); // today, the caller's hang-up arrives: the visit would move to today's slot as abandoned
    const pass = await projectReports();
    expect(pass.held).toBe(1);

    // Held: nothing of the change is applied. The facts are as published, one visit in one slot — never two (review 4a I1).
    const facts = await db.select().from(reportVisitFacts);
    expect(facts).toEqual([expect.objectContaining({ exitReason: "unknown", slotStart: oldSlot })]);
    expect((await db.select().from(reportVisitBuckets)).map(b => [b.slotStart.getTime(), b.entered, b.unknownExit, b.abandoned]))
      .toEqual([[oldSlot.getTime(), 1, 1, 0]]);
    const r = await readReport({ clients: ["cli_calls"], window: around() });
    expect(r.totals).toMatchObject({ entered: 1, abandoned: 0, unserved: { unknownExit: 1 } });
    expect(r.quality).toMatchObject({ projectorLagMs: 0, failingItems: 0, notProjected: { calls: 1, held: 1, failing: 0, quarantined: 0 }, heldSlots: 2 });
    expect(r.slots!.find(s => s.start === oldSlot.toISOString())).toMatchObject({ held: true, entered: 1 });
    expect((await projectorState()).lagMs).toBe(0); // a held call is not lag: it waits for a person
    expect(await unprojectedCalls()).toEqual([expect.objectContaining({ interactionId: c.id, state: "held" })]);
    // While held, recomputing every slot from the stored facts changes nothing: the running figures are the facts'.
    const held = await snapshot();
    await sql`UPDATE report_slots SET stale = true, stale_since = clock_timestamp()`;
    await projectReports();
    expect(await snapshot()).toEqual(held);

    // The explicit run (logged): the whole change goes through — out of the old slot, into today's, both restated.
    await as(admin);
    expect(await releaseHeldCalls({ userId: admin.id }, { clientId: "cli_calls" })).toBe(1);
    expect(await db.select().from(accessLog).where(eq(accessLog.action, "report.restate")))
      .toEqual([expect.objectContaining({ userId: admin.id, subject: "reports:cli_calls", detail: { released: 1, clientId: "cli_calls" } })]);
    await projectReports();
    expect(await db.select().from(reportVisitFacts)).toEqual([expect.objectContaining({ exitReason: "abandoned" })]);
    expect(await db.select().from(reportVisitBuckets).where(eq(reportVisitBuckets.slotStart, oldSlot))).toEqual([]);
    const after = await readReport({ clients: ["cli_calls"], window: around() });
    expect(after.totals).toMatchObject({ entered: 1, abandoned: 1, unserved: { unknownExit: 0 } });
    expect(after.quality).toMatchObject({ notProjected: { calls: 0, held: 0 }, heldSlots: 0 });
    const [restated] = await db.select().from(reportSlots).where(eq(reportSlots.slotStart, oldSlot));
    expect(restated.restatedAt).not.toBeNull();

    // The invariant: a full rebuild from the log gives exactly the running figures.
    const running = await snapshot();
    await rebuildReports();
    await projectReports();
    expect(await snapshot()).toEqual(running);
  });

  it("review 4a M1: a slot first computed while it was live, then changed by a fact arriving after it ended, is flagged restated", async () => {
    await staffTenant(f.tenantId);
    const c = await call();
    await roomEnds(c);
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '1 hour', exited_at = exited_at - interval '1 hour' WHERE interaction_id = ${c.id}`;
    await projectReports();
    const [fact] = await db.select().from(reportVisitFacts);
    // As if the worker computed it during the slot (it runs every 2 s) and a lead saw it then.
    await sql`UPDATE report_slots SET computed_at = slot_start + interval '14 minutes' WHERE slot_start = ${fact.slotStart.toISOString()}::timestamptz`;
    await callerLeaves(c);
    await projectReports();
    const [slot] = await db.select().from(reportSlots).where(eq(reportSlots.slotStart, fact.slotStart));
    expect(slot.restatedAt).not.toBeNull();
  });
});

describe("plan 02 P6 (0042): a day that has ended is read from its rollup, and the rollup is always the fold of its slots", () => {
  /** Move a whole call into the past — every row the projector derives it from — so all its facts land on an earlier day. */
  async function shift(c: Call, by: string) {
    await sql`UPDATE queue_visits SET entered_at = entered_at - ${by}::interval, exited_at = exited_at - ${by}::interval, created_at = created_at - ${by}::interval
      WHERE interaction_id = ${c.id}`;
    await sql`UPDATE interactions SET started_at = started_at - ${by}::interval, closed_at = closed_at - ${by}::interval WHERE id = ${c.id}`;
    await rewriteLog(tx => tx`UPDATE call_events SET recorded_at = recorded_at - ${by}::interval WHERE interaction_id = ${c.id}`);
    await sql`UPDATE worklist_items SET created_at = created_at - ${by}::interval, done_at = done_at - ${by}::interval WHERE interaction_id = ${c.id}`;
  }
  /** Rows where a current day's rollup and the sum of its slots' buckets differ, in any of the five tables, either way round. */
  async function rollupDrift(): Promise<number> {
    let drift = 0;
    for (const r of ROLLUPS) {
      const cols = [...r.keys, ...r.sums, ...r.maxes];
      const day = `SELECT x.client_id, x.day_start, ${cols.map(c => `x.${c}`).join(", ")} FROM report_${r.table}_days x
        JOIN report_days d ON d.client_id = x.client_id AND d.day_start = x.day_start WHERE NOT d.stale`;
      const slots = `SELECT b.client_id, d.day_start, ${r.keys.map(c => `b.${c}`).join(", ")}, ${[...r.sums.map(c => `sum(b.${c})`), ...r.maxes.map(c => `max(b.${c})`)].join(", ")}
        FROM report_${r.from ?? r.table}_buckets b JOIN report_days d ON d.client_id = b.client_id AND b.slot_start >= d.day_start AND b.slot_start < d.day_end
        WHERE NOT d.stale GROUP BY b.client_id, d.day_start, ${r.keys.map(c => `b.${c}`).join(", ")}`;
      drift += (await sql.unsafe(`(${day}) EXCEPT ALL (${slots})`)).length + (await sql.unsafe(`(${slots}) EXCEPT ALL (${day})`)).length;
    }
    return drift;
  }
  /** What a report says, without its freshness. */
  const figures = (r: Report) => ({ totals: r.totals, perLine: r.perLine, perQueue: r.perQueue, days: r.days, slots: r.slots, arrivals: r.arrivals,
    contacts: r.contacts, missed: r.missed, worklist: r.worklist, firstContact: r.firstContact, definitions: r.definitions, agents: r.agents });
  /** The same report read from slots alone: every rollup ignored for the read, then put back as it was. */
  async function fromSlots(window: ReturnType<typeof around>) {
    const fresh = (await db.select().from(reportDays)).filter(d => !d.stale);
    await sql`UPDATE report_days SET stale = true`;
    const r = await readReport({ clients: ["cli_calls"], window });
    for (const d of fresh) await db.update(reportDays).set({ stale: false }).where(eq(reportDays.dayStart, d.dayStart));
    return figures(r);
  }
  const dayOf = async (at: Date) => (await db.select().from(reportDays)).find(d => d.dayStart <= at && at < d.dayEnd);

  it("calls on three earlier days and today: each ended day is rolled up, today is not; the report is the same from rollups as from slots; " +
    "a rebuild gives the same rollups", async () => {
    await centreZone(f.tenantId); // days drawn in Johannesburg (0080: no calendar would draw them in UTC)
    await staffTenant(f.tenantId);
    for (const [ago, n] of [["3 days", 2], ["2 days", 1], ["1 day", 3], ["0 days", 2]] as const) {
      for (let i = 0; i < n; i++) {
        const c = await call(); await waited(c, 4 + i * 9);
        if (i % 2) await answered(c);
        await hangUp(c);
        await shift(c, ago);
      }
    }
    const pass = await projectReports();
    expect(pass.failed).toBe(0);
    expect(pass.rolled).toBeGreaterThanOrEqual(3);
    const today = localDateOf(Date.now(), SAST);
    const rows = await db.select().from(reportDays);
    // Every day with a computed slot has a row, drawn in the reporting zone; only the days that have ended are rolled up.
    expect(rows.every(d => d.zone === SAST)).toBe(true);
    expect(rows.filter(d => !d.stale).map(d => localDateOf(d.dayStart.getTime(), SAST)).sort())
      .toEqual(rows.map(d => localDateOf(d.dayStart.getTime(), SAST)).filter(d => d < today).sort());
    expect(rows.find(d => localDateOf(d.dayStart.getTime(), SAST) === today)?.stale).toBe(true);
    expect(await rollupDrift()).toBe(0);

    const window = around();
    const r = await readReport({ clients: ["cli_calls"], window });
    expect(r.totals.entered).toBe(8);
    expect(figures(r)).toEqual(await fromSlots(window));
    // A window of only ended days reads nothing but rollups — and the same figures.
    const past = reportWindow({ range: "custom", from: addDays(today, -4), to: addDays(today, -1) }, Date.now(), SAST);
    expect(figures(await readReport({ clients: ["cli_calls"], window: past }))).toEqual(await fromSlots(past));

    const running = await snapshot();
    await rebuildReports();
    expect(await db.select().from(reportDays)).toEqual([]);
    await projectReports();
    expect(await snapshot()).toEqual(running);
  });

  it("a late fact that restates a slot of a day already rolled up restates the day: stale in the same transaction, read from its slots meanwhile, " +
    "then rolled up again", async () => {
    await centreZone(f.tenantId);
    await staffTenant(f.tenantId);
    const c = await call();
    await roomEnds(c); // the visit leaves `unknown`…
    await shift(c, "30 hours"); // …on a day that has ended, less than 48 h before the late fact: restated, not held (LF-2)
    await projectReports();
    const [{ slotStart: oldSlot }] = await db.select().from(reportVisitFacts);
    const before = await dayOf(oldSlot);
    expect(before).toMatchObject({ stale: false });
    expect(await sql`SELECT entered, unknown_exit FROM report_visit_days WHERE day_start = ${before!.dayStart.toISOString()}::timestamptz`)
      .toEqual([{ entered: 1, unknown_exit: 1 }]);

    await callerLeaves(c); // the hang-up arrives now: the visit moves to today's slot, abandoned
    await intakeEvents();
    await deriveDirty();
    await rebucketStale();
    const [slot] = await db.select().from(reportSlots).where(eq(reportSlots.slotStart, oldSlot));
    expect(slot.restatedAt).not.toBeNull();
    // The slot's change marked its day stale in the same transaction: until it is rolled up again, the day is read from its slots.
    expect(await dayOf(oldSlot)).toMatchObject({ stale: true });
    const window = around();
    const mid = await readReport({ clients: ["cli_calls"], window });
    expect(mid.totals).toMatchObject({ entered: 1, abandoned: 1, unserved: { unknownExit: 0 } });
    expect(mid.days.find(d => d.start === before!.dayStart.toISOString())).toMatchObject({ entered: 0 });

    expect((await rollupDays()).rolled).toBe(1);
    expect(await dayOf(oldSlot)).toMatchObject({ stale: false });
    expect(await sql`SELECT entered FROM report_visit_days WHERE day_start = ${before!.dayStart.toISOString()}::timestamptz`).toEqual([]);
    expect(await rollupDrift()).toBe(0);
    expect(figures(await readReport({ clients: ["cli_calls"], window }))).toEqual(figures(mid));
    expect(figures(mid)).toEqual(await fromSlots(window));
  });

  it("LF-3: a held change leaves the day as published, rolled up and current; the explicit run restates the slot and its day, as a rebuild would", async () => {
    await staffTenant(f.tenantId);
    const c = await call();
    await roomEnds(c);
    await shift(c, "3 days");
    await projectReports();
    const [{ slotStart: oldSlot }] = await db.select().from(reportVisitFacts);
    const published = await snapshot();
    await callerLeaves(c);
    expect((await projectReports()).held).toBe(1);
    // Held: no fact, no bucket and no day moved; the day is still current and still the fold of its slots.
    expect(await snapshot()).toEqual(published);
    expect(await dayOf(oldSlot)).toMatchObject({ stale: false });
    expect(await rollupDrift()).toBe(0);
    const window = around();
    expect((await readReport({ clients: ["cli_calls"], window })).totals).toMatchObject({ entered: 1, unserved: { unknownExit: 1 } });

    await as(admin);
    expect(await releaseHeldCalls({ userId: admin.id })).toBe(1);
    await projectReports();
    const [slot] = await db.select().from(reportSlots).where(eq(reportSlots.slotStart, oldSlot));
    expect(slot.restatedAt).not.toBeNull();
    expect(await dayOf(oldSlot)).toMatchObject({ stale: false });
    expect(await sql`SELECT entered FROM report_visit_days WHERE day_start = ${(await dayOf(oldSlot))!.dayStart.toISOString()}::timestamptz`).toEqual([]);
    expect(await rollupDrift()).toBe(0);
    const after = await readReport({ clients: ["cli_calls"], window });
    expect(after.totals).toMatchObject({ entered: 1, abandoned: 1, unserved: { unknownExit: 0 } });
    expect(figures(after)).toEqual(await fromSlots(window));
    // The running figures — days included — are what a full rebuild gives.
    const running = await snapshot();
    await rebuildReports();
    await projectReports();
    expect(await snapshot()).toEqual(running);
    // Only the restatement marker differs: a rebuild computes every slot once, so none of them is a restatement.
    const unmarked = (r: Report) => ({ ...figures(r), slots: r.slots?.map(({ restated: _, ...slot }) => slot) });
    expect(unmarked(await readReport({ clients: ["cli_calls"], window }))).toEqual(unmarked(after));
  });

  it("a calendar moved to another zone redraws every day in it; a window in either zone reads what its slots say", async () => {
    await staffTenant(f.tenantId);
    for (const ago of ["2 days", "1 day 5 hours", "20 hours"]) { const c = await call(); await waited(c, 7); await hangUp(c); await shift(c, ago); }
    await projectReports();
    const sast = await db.select().from(reportDays);
    expect(sast.length).toBeGreaterThanOrEqual(2);

    const LONDON = "Europe/London";
    await db.insert(calendars).values({ id: "cal_calls", tenantId: f.tenantId, name: "Calls", timeZone: LONDON, weekly: [] });
    await projectReports();
    const london = await db.select().from(reportDays);
    expect(london.every(d => d.zone === LONDON)).toBe(true);
    for (const d of london) expect(reportWindow({ range: "custom", from: localDateOf(d.dayStart.getTime(), LONDON), to: localDateOf(d.dayStart.getTime(), LONDON) },
      Date.now(), LONDON).start).toBe(d.dayStart.getTime());
    expect(london.filter(d => !d.stale).length).toBeGreaterThanOrEqual(1);
    expect(await rollupDrift()).toBe(0);
    const today = localDateOf(Date.now(), LONDON);
    const inLondon = reportWindow({ range: "custom", from: addDays(today, -4), to: today }, Date.now(), LONDON);
    const r = await readReport({ clients: ["cli_calls"], window: inLondon });
    expect(r.totals.entered).toBe(3);
    expect(figures(r)).toEqual(await fromSlots(inLondon));
    // A window still drawn in the old zone matches no day row: it reads its slots, and says the same.
    const inSast = around();
    expect((await readReport({ clients: ["cli_calls"], window: inSast })).totals.entered).toBe(3);
  });

  it("a day drawn in another zone that starts at the same instant but ends at another is never read as this zone's day " +
    "(Berlin's 25-hour 26 Oct 2025 starts at SAST's midnight)", async () => {
    // Between a calendar's zone change and the next pass, the days are still drawn in the old zone (redrawDays).
    await staffTenant(f.tenantId);
    const c = await call(); await waited(c, 7); await hangUp(c);
    await shift(c, `${Date.now() - Date.parse("2025-10-26T22:30:00Z")} milliseconds`); // 23:30 in Berlin on the 26th, 00:30 SAST on the 27th
    await db.insert(calendars).values({ id: "cal_calls", tenantId: f.tenantId, name: "Calls", timeZone: "Europe/Berlin", weekly: [] });
    await projectReports();
    const sastDay = reportWindow({ range: "custom", from: "2025-10-26", to: "2025-10-26" }, Date.now(), SAST);
    const [berlin] = await db.select().from(reportDays);
    expect(berlin).toMatchObject({ zone: "Europe/Berlin", stale: false, dayStart: new Date(sastDay.start) });
    expect(berlin.dayEnd.getTime() - sastDay.end).toBe(3_600_000);

    const w = reportWindow({ range: "custom", from: "2025-10-26", to: "2025-10-27" }, Date.now(), SAST);
    const r = await readReport({ clients: ["cli_calls"], window: w });
    expect(r.days.map(d => d.entered)).toEqual([0, 1]);
    expect(figures(r)).toEqual(await fromSlots(w));
  });
});

describe("the projector survives a crash and a bad call", () => {
  it("stopped after reading the log (before deriving), the next pass resumes from the watermark: nothing lost, nothing twice", async () => {
    await staffTenant(f.tenantId);
    for (let i = 0; i < 3; i++) { const c = await call(); await waited(c, 8); await hangUp(c); }
    expect(await intakeEvents()).toBeGreaterThan(0); // …and the worker dies here
    expect((await db.select().from(reportDirty)).length).toBe(3);
    expect(await intakeEvents()).toBe(0); // the watermark held
    await projectReports();
    expect(await visitTotals()).toMatchObject({ entered: 3, abandoned: 3 });
    const once = await snapshot();
    await rebuildReports();
    await projectReports();
    expect(await snapshot()).toEqual(once);
  });

  it("one call whose derivation throws is skipped and retried after its backoff; the rest are projected; it is counted, never lag", async () => {
    await staffTenant(f.tenantId);
    const calls: Call[] = [];
    for (let i = 0; i < 3; i++) { const c = await call(); await waited(c, 8); await hangUp(c); calls.push(c); }
    const bad = calls[1].id!;
    const failing: EachItem = async (_sweep, itemId, work) => {
      try { if (itemId === bad) throw new Error("simulated crash in derivation"); await work(); return true; } catch { return false; }
    };
    const pass = await projectReports({ each: failing });
    expect(pass.failed).toBe(1);
    expect(await visitTotals()).toMatchObject({ entered: 2, abandoned: 2 });
    expect((await db.select().from(reportDirty))).toEqual([expect.objectContaining({ interactionId: bad, attempts: 1, nextAttemptAt: expect.any(Date) })]);
    // Review 4a I3: a failing call is counted as not projected — the lag is the work the projector will do by itself.
    expect(await projectorState()).toMatchObject({ failing: 1, lagMs: 0, dirty: 0 });
    const r = await readReport({ clients: ["cli_calls"], window: around() });
    expect(r.quality).toMatchObject({ failingItems: 1, notProjected: { calls: 1, failing: 1 }, projectorLagMs: 0 });
    // Not due yet: the next pass leaves it alone (2 s backoff), then a pass after the backoff projects it.
    expect((await projectReports()).derived).toBe(0);
    await sql`UPDATE report_dirty SET next_attempt_at = clock_timestamp() - interval '1 second'`;
    await projectReports();
    expect(await visitTotals()).toMatchObject({ entered: 3, abandoned: 3 });
    expect(await db.select().from(reportDirty)).toEqual([]);
    expect(await projectorState()).toMatchObject({ failing: 0, lagMs: 0 });
  });

  it("review 4a I3: twelve calls failing every derivation cost the engine one lease decision, not one per call per pass — the tick is not slowed", async () => {
    await staffTenant(f.tenantId);
    for (let i = 0; i < 12; i++) { const c = await call(); await waited(c, 8); await hangUp(c); }
    // A derivation bug that hits every call (slots, named client@slot, still go through).
    const broken: EachItem = async (_sweep, itemId, work) => {
      try { if (!itemId.includes("@")) throw new Error("simulated derivation bug"); await work(); return true; } catch { return false; }
    };
    // Every engine decision — the only way to the lease row lock the tick needs — is a `decisions` row.
    const decisions = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM decisions`)[0].n;
    const alert = projectorAlerts(f.worker.engine);
    const before = await decisions();
    expect(await projectReports({ each: broken, alert })).toMatchObject({ failed: 12, alerted: 12 });
    expect(await decisions() - before).toBe(1);
    // Back-to-back passes, as the worker runs them every 2 s, beside an engine decision (what every tick step makes,
    // under the lease row lock): no failing call is due (backoff), none is alerted again, nothing queues the tick.
    let slowest = 0;
    for (let i = 0; i < 5; i++) {
      const [p, ms] = await Promise.all([projectReports({ each: broken, alert }),
        (async () => { const t0 = performance.now(); await decide(f.worker.engine, async () => {}); return performance.now() - t0; })()]);
      expect(p).toMatchObject({ failed: 0, alerted: 0 });
      slowest = Math.max(slowest, ms);
    }
    console.log(`review 4a I3: slowest engine decision beside a projector pass with 12 failing calls: ${Math.round(slowest)} ms`);
    // Every backoff run out within the minute: the calls are retried and fail again, but nothing is alerted twice.
    await sql`UPDATE report_dirty SET next_attempt_at = NULL`;
    expect(await projectReports({ each: broken, alert })).toMatchObject({ failed: 12, alerted: 0 });
    expect(await decisions() - before).toBe(1 + 5); // the projector's one alert decision, and the five decisions beside it
    // The one decision: the first ALERT_ITEMS calls by name, each with its call's scope, and the rest as a count.
    const raised = await db.select().from(callEvents).where(eq(callEvents.type, "alert.raised"));
    expect(raised.filter(a => (a.payload as { kind: string }).kind === "report_projection_failed")).toHaveLength(ALERT_ITEMS);
    expect(raised.filter(a => (a.payload as { kind: string }).kind === "report_projection_failed").every(a => a.interactionId)).toBe(true);
    expect(raised.filter(a => (a.payload as { kind: string }).kind === "report_projection_failing").map(a => a.payload))
      .toEqual([expect.objectContaining({ more: 12 - ALERT_ITEMS })]);
    expect(await projectorState()).toMatchObject({ failing: 12, lagMs: 0 });
  });

  it("review 4a I3: an operator quarantines a poison call and lets it retry — both logged; quarantined is counted, never lag, never retried", async () => {
    await staffTenant(f.tenantId);
    const c = await call(); await waited(c, 8); await hangUp(c);
    const poison: EachItem = async (_sweep, itemId, work) => {
      try { if (itemId === c.id) throw new Error("simulated poison call"); await work(); return true; } catch { return false; }
    };
    await projectReports({ each: poison });
    await as(admin);
    expect(await quarantineCall(c.id!, "derivation throws on its legs; ticket 42", { userId: admin.id })).toBe(true);
    expect(await quarantineCall(c.id!, "again", { userId: admin.id })).toBe(false);
    expect(await quarantineCall("int_nobody", "no such call", { userId: admin.id })).toBe(false);
    await sql`UPDATE report_dirty SET next_attempt_at = NULL`;
    expect((await projectReports({ each: poison })).failed).toBe(0); // never tried while quarantined
    expect(await projectorState()).toMatchObject({ quarantined: 1, failing: 0, lagMs: 0 });
    expect(await unprojectedCalls()).toEqual([expect.objectContaining({ interactionId: c.id, state: "quarantined", reason: "derivation throws on its legs; ticket 42" })]);
    // A rebuild keeps it quarantined: it would only fail again.
    await rebuildReports();
    await projectReports({ each: poison });
    expect(await projectorState()).toMatchObject({ quarantined: 1, failing: 0 });

    expect(await retryCall(c.id!, { userId: admin.id })).toBe(true);
    await projectReports();
    expect(await visitTotals()).toMatchObject({ entered: 1, abandoned: 1 });
    expect(await projectorState()).toMatchObject({ quarantined: 0, failing: 0, dirty: 0 });
    expect((await db.select().from(accessLog)).filter(a => a.action.startsWith("report.")).map(a => [a.action, a.subject, a.userId]))
      .toEqual([["report.quarantine", `call:${c.id}`, admin.id], ["report.retry", `call:${c.id}`, admin.id]]);
  });

  it("probe P2: three projectors at once agree with a rebuild", async () => {
    await staffTenant(f.tenantId);
    for (let i = 0; i < 6; i++) { const c = await call(); await waited(c, 3 + i * 4); if (i % 2) await answered(c); await hangUp(c); }
    await Promise.all([projectReports(), projectReports(), projectReports()]);
    const once = await snapshot();
    await rebuildReports(); await projectReports();
    expect(await snapshot()).toEqual(once);
  });
});

describe("§2.2: two clients never share a bucket, and a report reads only its viewer's clients", () => {
  it("one call on each client's line: one bucket each; a report over one client sees only it", async () => {
    await db.insert(clients).values({ id: "cli_other", tenantId: f.tenantId, name: "Other client" });
    await db.insert(numbers).values({ id: "num_other", e164: OTHER_LINE, tenantId: f.tenantId, clientId: "cli_other", label: "Other line" });
    await staffTenant(f.tenantId);
    const mine = await call(); await waited(mine, 8); await hangUp(mine);
    const theirs = await call(OTHER_LINE); await waited(theirs, 8); await hangUp(theirs);
    await projectReports();
    const rows = await db.select().from(reportVisitBuckets);
    expect(rows.map(r => [r.clientId, r.numberId, r.abandoned]).sort()).toEqual([["cli_calls", "num_calls", 1], ["cli_other", "num_other", 1]]);
    expect((await readReport({ clients: ["cli_calls"], window: around() })).totals.abandoned).toBe(1);
    const both = await readReport({ clients: ["cli_calls", "cli_other"], window: around() });
    expect(both.totals.abandoned).toBe(2);
    expect(both.perLine.map(l => l.label)).toEqual(["Calls", "Other line"]);
    expect((await readReport({ clients: [], window: around() })).totals.entered).toBe(0);
  });

  it("stage 4b: the report names every line and queue in its scope — a line with no calls yet too — with each queue's T and S now, and never another client's", async () => {
    await db.insert(clients).values({ id: "cli_other", tenantId: f.tenantId, name: "Other client" });
    await db.insert(numbers).values({ id: "num_other", e164: OTHER_LINE, tenantId: f.tenantId, clientId: "cli_other", label: "Other line" });
    await staffTenant(f.tenantId);
    const mine = await call(); await waited(mine, 8); await hangUp(mine);
    await db.update(queues).set({ slThresholdSeconds: 30, shortAbandonSeconds: 8 }).where(eq(queues.clientId, "cli_calls"));
    await projectReports();
    const only = await readReport({ clients: ["cli_calls"], window: around() });
    expect(only.scope.lines).toEqual([{ id: "num_calls", label: "Calls" }]);
    expect(only.scope.queues).toEqual([expect.objectContaining({ slThresholdSeconds: 30, shortAbandonSeconds: 8 })]);
    // The visit was stamped before the change (CV-2): the figures keep 20 s and 5 s while the queue now says 30 and 8.
    expect(only.definitions.versions).toEqual([{ slThresholdSeconds: 20, shortAbandonSeconds: 5, visits: 1 }]);
    const both = await readReport({ clients: ["cli_calls", "cli_other"], window: around() });
    expect(both.scope.lines.map(l => l.label)).toEqual(["Calls", "Other line"]);
    expect(both.perLine.map(l => l.label)).toEqual(["Calls"]);
  });
});

describe("GET /api/reports and the CSV export", () => {
  it("a lead reads today: SL is n/a (null) with nothing under it, failures are not measured, the read is logged", async () => {
    await centreZone(f.tenantId);
    await as(lead);
    const res = await get(reportsRoute);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ zone: SAST, window: { range: "today", slotCount: 96 }, totals: { serviceLevel: { num: 0, den: 0, value: null }, failure: null },
      failureRegister: { measured: false }, definitions: { flags: { F1: false, F7: false }, mixed: false } });
    expect(body.slots).toHaveLength(96);
    expect(await db.select().from(accessLog).where(eq(accessLog.action, "report.view"))).toEqual([expect.objectContaining({ userId: lead.id })]);
  });

  it("review 4a M9: report.view is logged once per view — a poll of the same view is not; a new line, or an hour later, is", async () => {
    await as(lead);
    const views = async () => (await db.select().from(accessLog).where(eq(accessLog.action, "report.view"))).map(a => a.subject);
    for (let i = 0; i < 5; i++) expect((await get(reportsRoute)).status).toBe(200);
    expect(await views()).toHaveLength(1);
    await get(reportsRoute, "?line=num_calls");
    await get(reportsRoute, "?line=num_calls");
    await get(reportsRoute);
    const [today] = await views();
    expect(await views()).toEqual([today, `${today} line=num_calls`, today]);
    await rewriteLog(tx => tx`UPDATE access_log SET at = at - interval '61 minutes'`);
    await get(reportsRoute);
    expect(await views()).toHaveLength(4);
  });

  it("an agent is refused; a lead is refused the week; a manager reads a week and a custom range, at most 400 days", async () => {
    await as(agent);
    expect((await get(reportsRoute)).status).toBe(403);
    await as(lead);
    expect((await get(reportsRoute, "?range=week")).status).toBe(403);
    await as(admin);
    const week = await (await get(reportsRoute, "?range=week")).json();
    expect(week.window.days).toBe(7);
    expect((await get(reportsRoute, "?range=custom&from=2026-01-01&to=2026-01-31")).status).toBe(200);
    expect((await get(reportsRoute, "?range=custom&from=2025-01-01&to=2026-02-05")).status).toBe(400);
    expect((await get(reportsRoute, "?range=custom&from=2026-02-30&to=2026-03-01")).status).toBe(400);
    expect((await get(reportsRoute, "?range=bogus")).status).toBe(400);
    expect((await get(reportsRoute, "?line=num_nobodys")).status).toBe(404);
    expect((await get(reportsRoute, "?line=num_calls")).status).toBe(200);
  });

  it("the export is the manager's: one row per slot × line × queue, rates as numerator and denominator, logged", async () => {
    await centreZone(f.tenantId);
    await staffTenant(f.tenantId);
    const c = await call(); await answered(c); await hangUp(c);
    await projectReports();
    await as(lead);
    expect((await get(exportRoute)).status).toBe(403);
    await as(admin);
    const res = await get(exportRoute);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const [header, row, ...rest] = (await res.text()).trim().split("\r\n");
    expect(rest).toEqual([]);
    const cols = header.split(","), cells = row.split(",");
    const at = (name: string) => cells[cols.indexOf(name)];
    expect([at("line"), at("entered"), at("answered"), at("sl_num"), at("sl_den"), at("abandon_den"), at("sl_threshold_s")]).toEqual(["Calls", "1", "1", "1", "1", "1", "20"]);
    // Review 4a M6: what reproduces the labels, and the slot on the centre's clock.
    expect([at("sl_bound"), at("sl_uncertain_n"), at("abandon_bound"), at("abandoned_uncertain_n"), at("restated"), at("held")]).toEqual(["", "0", "", "0", "false", "false"]);
    expect(at("slot_start_local")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}\+02:00$/);
    expect(Date.parse(at("slot_start_local").replace(/(\+\d{2}:\d{2})$/, ":00$1"))).toBe(Date.parse(at("slot_start_utc")));
    expect(await db.select().from(accessLog).where(eq(accessLog.action, "report.export"))).toEqual([expect.objectContaining({ userId: admin.id })]);
  });
});
