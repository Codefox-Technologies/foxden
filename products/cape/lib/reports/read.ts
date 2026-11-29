import { and, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { calendarDays, calendars, publicHolidays } from "@/lib/db/schema/calendar";
import { queues } from "@/lib/db/schema/hold-transfer";
import { clients, numbers } from "@/lib/db/schema/scope";
import { evaluateCalendar, type CalendarSpec } from "@/lib/routing/calendar";
import { soleTenantId } from "@/lib/worklist/query";
import { contactFigures, type ContactRow, definitionsOf, firstContactFigures, MISSED_OUTCOMES, sumVisits, visitFigures, worklistFigures, type VisitSums } from "./metrics";
import { projectorState } from "./project";
import { addDays, localStamp, SLOT_MS, type ReportWindow } from "./zone";

/**
 * The clients a viewer's reports may cover. Today that is every client of the
 * one tenant (M1: one tenant, users carry none); this is the one place M4's
 * client authorisation plugs in. A report never reads outside this list.
 */
export async function reportClients(_viewer: { id: string }): Promise<string[]> {
  const tenantId = await soleTenantId();
  if (!tenantId) return [];
  return (await db.select({ id: clients.id }).from(clients).where(eq(clients.tenantId, tenantId))).map(r => r.id);
}

/** Up to this many slots the report carries its 15-minute slots (today, a week, a short custom range); beyond it, days only. */
export const SLOT_DETAIL_LIMIT = 8 * 100;

export interface ReportQuery { clients: string[]; window: ReportWindow; numberId?: string; queueId?: string;
  /** Stage 10 P2: the outbound section's own filters (the rest of the report is not narrowed by them). */
  campaignId?: string; userId?: string }

export const VISIT_SUMS = sql.raw(`sum(entered)::float8 AS "entered", sum(answered)::float8 AS "answered", sum(sl_met)::float8 AS "slMet",
  sum(abandoned)::float8 AS "abandoned", sum(short_abandoned)::float8 AS "short", sum(timed_out)::float8 AS "timedOut",
  sum(rejected_empty)::float8 AS "rejectedEmpty", sum(unknown_exit)::float8 AS "unknownExit", sum(failure)::float8 AS "failure",
  sum(sum_wait_answered_ms)::float8 AS "sumWaitAnsweredMs", sum(answered_wait_n)::float8 AS "answeredWaitN",
  sum(answered_bounded_n)::float8 AS "answeredBoundedN", sum(sl_uncertain_n)::float8 AS "slUncertainN",
  sum(sum_wait_abandoned_ms)::float8 AS "sumWaitAbandonedMs", sum(abandoned_wait_n)::float8 AS "abandonedWaitN",
  sum(abandoned_bounded_n)::float8 AS "abandonedBoundedN", sum(abandoned_uncertain_n)::float8 AS "abandonedUncertainN",
  max(max_observed_wait_ms)::float8 AS "maxObservedWaitMs", max(max_bounded_wait_ms)::float8 AS "maxBoundedWaitMs",
  sum(bounded_n)::float8 AS "boundedN", sum(unknown_n)::float8 AS "unknownN"`);
/** Raw-SQL timestamps go as ISO strings with a cast: postgres-js will not bind a Date through Drizzle's `sql`. */
const iso = (ms: number) => new Date(ms).toISOString();
const MISSED_LIST = sql.raw(MISSED_OUTCOMES.map(o => `'${o}'`).join(", "));

/** BK-4's attribution rules and the definitions in force, printed with every report ("vendors differ on them"). */
export const DEFINITIONS = {
  flags: { F1: false, F2: false, F3: false, F4: false, F5: false, F7: false },
  attribution: [
    "Queue visits count in the 15-minute slot they left; arrivals (calls per hour) in the slot the call started.",
    "Contacts, outcomes, end causes and missed calls count in the slot the call closed.",
    "Worklist items count as created in the slot they were created and as cleared in the slot they were done; time to clear is done minus created.",
    "Each contact counts once in first-contact figures, against the queue it first entered.",
    "An agent's call counts in the slot she left it, its wrap in the slot the wrap ended, an item she cleared in the slot she cleared it.",
  ],
  serviceLevel: "Answered within T ÷ (answered + abandoned + unserved + failures). Short abandons (under S) are in neither denominator (F1 off).",
  abandonRate: "Abandoned (wait at least S) ÷ (answered + abandoned). Unserved calls are not in it (F5 off).",
  unserved: "Timed out, nobody logged in (rejected-empty) and calls whose exit nothing showed (unknown). Never counted as abandoned.",
  failure: "Not measured: Cape records no system-failure exit yet, so failures are shown as not measured, never as zero (QM-1).",
  bounded: "A bounded wait is an upper bound (\"at most\"): when a hang-up or an answer reached us, not when it happened. A bounded abandon at least S counts as abandoned and a bounded answer over T as not met, so uncertainty never flatters a figure: the abandon rate is then \"at most\" and the service level \"at least\". The longest wait leaves out unknown waits and says how many.",
  answeredOfEntered: "Answered ÷ entered: queue visits answered out of all that left the queue. Not an agent answer rate.",
  inHours: "In hours is the line calendar as it is configured now, applied to each slot.",
  transfers: "Transfer-in, transfer-return and rescue visits count in their queue (F7 off).",
  agents: "Per agent: calls she took (an outbound call only once answered; a consult she only advised on is not one), talk from her confirmed join to her leave minus the caller's holds, the holds while the call was hers, and wrap from her leave to her wrap-up, at most the 300 s wrap-up grace or until her next call, counted as inferred when no wrap-up ended it. Talk with no join time on Cape's clock is untimed, never zero. Counted by line, not by queue; listed by name, never ranked.",
} as const;

/**
 * One bucket table over the window, as rows tagged with their `day` (1 = the window's first): each (client, day of
 * the window) from its day rollup (0042) when that rollup is current — drawn
 * in the window's zone with exactly this day's bounds — and from its
 * 15-minute slots otherwise (today, a day changed since it was rolled up).
 * One statement, so one snapshot: a slot change marks its day stale in the
 * same transaction, so a day read from its rollup is always the fold of its
 * slots, and no day is counted twice or missed. A rollup can make a report
 * faster, never different (plan 02 P6). Exported for `scripts/reports-load.ts`'s EXPLAIN.
 */
export function daysOrSlots(table: "visit" | "arrival" | "contact" | "worklist" | "first_contact" | "agent" | "agent_user" | "attempt" | "attempt_user"
  | "attempt_campaign" | "attempt_user_campaign" | "attempt_outcome", columns: string, clientIds: string[], w: ReportWindow, where?: SQL) {
  const cols = sql.raw(columns);
  // An agent's day over every line (0045) is rolled up from the same slot buckets as her day by line; the outbound
  // report's coarser days (0066) from the attempt buckets.
  const buckets = sql.raw(`report_${table === "agent_user" ? "agent" : table.startsWith("attempt") ? "attempt" : table}_buckets`);
  // Stage 10 P2: a filter on the rows themselves (a campaign, an agent), applied inside each side's read so an index can serve it.
  const narrow = where ? sql` AND (${where})` : sql``;
  const clients = clientArray(clientIds);
  const days = sql`unnest(${timestamps(w.days.map(d => d.start))}, ${timestamps(w.days.map(d => d.end))}) WITH ORDINALITY d(day_start, day_end, n)`;
  // A day of the window is current when report_days says so for this zone and these bounds; the rollup side joins on it
  // and the slots side is its anti-join — the same test both ways, in one statement. Written as joins against
  // report_days (not as a flag computed per day) so the planner sizes each side from report_days' statistics: as a flag
  // it guessed half the days stale, costed a year at a million rows, sorted on disk and compiled the query to match.
  // The slots side reads each day through a LATERAL, fenced by OFFSET 0 so the planner cannot pull it up into a join:
  // one index range scan per day. As a join it hashed on the client and tested every slot of the year against every
  // stale day (15 M rows discarded, 1.1 s, for a year of Codefox's calls with no day rolled up). Stage 4d.
  // An agent's days (0045) are many rows a day — one per agent — so their rollup side reads each client's window as one
  // index range and keeps the current days by a join, rather than probing day by day (4 375 probes for a BPO year: ~40 ms
  // of the agents' ~130). Which days count is the same test either way.
  // Stage 10 P2: an outbound day is many rows too (agent × campaign × outcome), read the same way.
  const rollup = table === "agent" || table === "agent_user" || table.startsWith("attempt")
    ? sql`SELECT ${cols}, d.n AS day FROM unnest(${clients}) c(client_id)
      JOIN LATERAL (SELECT * FROM ${sql.raw(`report_${table}_days`)} x WHERE x.client_id = c.client_id
        AND x.day_start >= ${iso(w.start)}::timestamptz AND x.day_start < ${iso(w.end)}::timestamptz${narrow}) x ON true
      JOIN report_days r ON r.client_id = x.client_id AND r.day_start = x.day_start AND r.zone = ${w.zone} AND NOT r.stale
      JOIN ${days} ON d.day_start = r.day_start AND d.day_end = r.day_end`
    : sql`SELECT ${cols}, d.n AS day FROM report_days r
      JOIN ${days} ON d.day_start = r.day_start AND d.day_end = r.day_end
      JOIN ${sql.raw(`report_${table}_days`)} x ON x.client_id = r.client_id AND x.day_start = r.day_start
      WHERE r.client_id = ANY(${clients}) AND r.zone = ${w.zone} AND NOT r.stale`;
  return sql`(${rollup}
    UNION ALL
    SELECT ${cols}, d.n AS day FROM unnest(${clients}) c(client_id), ${days},
      LATERAL (SELECT ${cols} FROM ${buckets} b
        WHERE b.client_id = c.client_id AND b.slot_start >= d.day_start AND b.slot_start < d.day_end${narrow} OFFSET 0) x
      WHERE NOT EXISTS (SELECT 1 FROM report_days r WHERE r.client_id = c.client_id AND r.day_start = d.day_start AND r.day_end = d.day_end
        AND r.zone = ${w.zone} AND NOT r.stale)) src`;
}
/** A list of instants as ONE parameter (an array literal): a year as 365 parameters cost 30–40 ms of planning per query (stage 4d). */
const timestamps = (list: number[]) => sql`${`{${list.map(iso).join(",")}}`}::timestamptz[]`;
export const VISIT_COLUMNS = `queue_id, number_id, sl_threshold_s, short_s, entered, answered, sl_met, abandoned, short_abandoned, timed_out, rejected_empty,
  unknown_exit, failure, sum_wait_answered_ms, answered_wait_n, answered_bounded_n, sl_uncertain_n, sum_wait_abandoned_ms, abandoned_wait_n,
  abandoned_bounded_n, abandoned_uncertain_n, max_observed_wait_ms, max_bounded_wait_ms, bounded_n, unknown_n`;

export async function readReport(q: ReportQuery) {
  const w = q.window;
  const clientList = clientArray(q.clients);
  const inWindow = sql`client_id = ANY(${clientList}) AND slot_start >= ${iso(w.start)}::timestamptz AND slot_start < ${iso(w.end)}::timestamptz`;
  const line = q.numberId !== undefined ? sql` AND number_id = ${q.numberId}` : sql``;
  const queue = q.queueId !== undefined ? sql` AND queue_id = ${q.queueId}` : sql``;
  const withSlots = w.slotCount <= SLOT_DETAIL_LIMIT;
  const rows = async <T>(query: SQL) => [...await db.execute<T & Record<string, unknown>>(query)] as T[];

  // Totals, lines, queues and days read each day once — from its rollup or its slots; the 15-minute detail, when the
  // window is short enough to carry it, reads slots (plan 02 P6: a year is 365 rows per line × queue, not 35 040).
  const visits = daysOrSlots("visit", VISIT_COLUMNS, q.clients, w);
  const arrivals = daysOrSlots("arrival", "number_id, arrivals, out_of_hours", q.clients, w);
  const contactsSrc = daysOrSlots("contact", "number_id, outcome, end_cause, number_class, contacts", q.clients, w);
  const worklist = daysOrSlots("worklist", "number_id, created, done, sum_clear_ms, max_clear_ms", q.clients, w);
  const firsts = daysOrSlots("first_contact", "queue_id, number_id, contacts, served, sum_served_wait_ms, served_wait_n, served_bounded_n, unknown_n",
    q.clients, w);
  // Without a line filter, an agent's days over every line (0045): one row per agent per day, not per line too. With one,
  // only the line's own client is read: a line belongs to one client, and a BPO year by line is ~314 k rows over all of them.
  const lineClients = q.numberId === undefined ? q.clients
    : (await db.select({ id: numbers.clientId }).from(numbers).where(eq(numbers.id, q.numberId))).map(r => r.id).filter(id => q.clients.includes(id));
  const agentsSrc = q.numberId !== undefined ? daysOrSlots("agent", AGENT_COLUMNS, lineClients, w) : daysOrSlots("agent_user", AGENT_USER_COLUMNS, q.clients, w);
  const visitWhere = sql`TRUE${line}${queue}`;
  const lineWhere = sql`TRUE${line}`;
  type VisitSet = VisitSums & { set: "version" | "line" | "queue" | "day" | "slot"; slThresholdSeconds: number; shortAbandonSeconds: number;
    numberId: string; queueId: string; day: number; slot: Date };
  type Arrivals = { day: number; slot: Date; arrivals: number; outOfHours: number };
  type Missed = { day: number; slot: Date; missed: number };
  const [visitSets, arrivalsByDay, arrivalsBySlot, contactRows, missedBySlot, worklistRow, firstRows, slotFlags, held, state, labels,
    inHours, agentRows] = await Promise.all([
    // The four visit groupings from one read of the window, materialised once and aggregated four ways in one statement
    // (stage 4d). Review 4a I4 measured one GROUPING SETS scan slower than four parallel seq scans of slots; reads are now
    // per-day index probes, which do not run in parallel either, so reading the window once beats reading it four times.
    // Not GROUPING SETS: its planner sized the slots side from an anti-join it cannot estimate and sorted a year on disk.
    Promise.all([
      rows<VisitSet>(sql`WITH v AS MATERIALIZED (SELECT * FROM ${visits} WHERE ${visitWhere})
        SELECT 'version' AS set, sl_threshold_s AS "slThresholdSeconds", short_s AS "shortAbandonSeconds", NULL AS "numberId", NULL AS "queueId",
          NULL::bigint AS day, ${VISIT_SUMS} FROM v GROUP BY 2, 3
        UNION ALL SELECT 'line', NULL, NULL, number_id, NULL, NULL, ${VISIT_SUMS} FROM v GROUP BY number_id
        UNION ALL SELECT 'queue', NULL, NULL, NULL, queue_id, NULL, ${VISIT_SUMS} FROM v GROUP BY queue_id
        UNION ALL SELECT 'day', NULL, NULL, NULL, NULL, day, ${VISIT_SUMS} FROM v GROUP BY day`),
      withSlots ? rows<VisitSet>(sql`SELECT 'slot' AS set, slot_start AS slot, ${VISIT_SUMS} FROM report_visit_buckets
        WHERE ${inWindow}${line}${queue} GROUP BY 2`) : [],
    ]).then(sets => sets.flat()),
    rows<Arrivals>(sql`SELECT day, sum(arrivals)::float8 AS arrivals, sum(out_of_hours)::float8 AS "outOfHours"
      FROM ${arrivals} WHERE ${lineWhere} GROUP BY 1`),
    withSlots ? rows<Arrivals>(sql`SELECT slot_start AS slot, sum(arrivals)::float8 AS arrivals, sum(out_of_hours)::float8 AS "outOfHours"
      FROM report_arrival_buckets WHERE ${inWindow}${line} GROUP BY 1`) : [],
    // Contacts by day, outcome, end cause and number class, read once: the totals and each day's missed calls are both folds of it.
    rows<ContactRow & { day: number }>(sql`SELECT day, outcome, end_cause AS "endCause", number_class AS "numberClass",
      sum(contacts)::float8 AS contacts FROM ${contactsSrc} WHERE ${lineWhere} GROUP BY 1, 2, 3, 4`),
    withSlots ? rows<Missed>(sql`SELECT slot_start AS slot, sum(contacts)::float8 AS missed
      FROM report_contact_buckets WHERE ${inWindow}${line} AND outcome IN (${MISSED_LIST}) GROUP BY 1`) : [],
    rows<{ created: number; done: number; sumClearMs: number; maxClearMs: number | null }>(sql`SELECT COALESCE(sum(created), 0)::float8 AS created,
      COALESCE(sum(done), 0)::float8 AS done, COALESCE(sum(sum_clear_ms), 0)::float8 AS "sumClearMs", max(max_clear_ms)::float8 AS "maxClearMs"
      FROM ${worklist} WHERE ${lineWhere}`),
    rows<{ key: string; contacts: number; served: number; sumServedWaitMs: number; servedWaitN: number; servedBoundedN: number; unknownN: number }>(sql`
      SELECT queue_id AS key, sum(contacts)::float8 AS contacts, sum(served)::float8 AS served, sum(sum_served_wait_ms)::float8 AS "sumServedWaitMs",
        sum(served_wait_n)::float8 AS "servedWaitN", sum(served_bounded_n)::float8 AS "servedBoundedN", sum(unknown_n)::float8 AS "unknownN"
      FROM ${firsts} WHERE ${visitWhere} GROUP BY 1`),
    rows<{ slot: Date }>(sql`SELECT DISTINCT slot_start AS slot FROM report_slots WHERE ${inWindow} AND restated_at IS NOT NULL`),
    heldSlots(q.clients, w),
    projectorState(),
    scopeLabels(q.clients),
    withSlots ? slotHours(q.clients, w) : Promise.resolve(null),
    // Plan 02 P5 (D6): each agent's figures, by line (a call can visit several queues; the agent table is not narrowed by one).
    // Summed per agent first, then named: joining the names before the sum cost ~90 ms over a BPO year.
    rows<AgentSums & { userId: string; name: string | null }>(sql`SELECT a.*, u.name FROM (SELECT src.user_id AS "userId", ${AGENT_SUMS}
      FROM ${agentsSrc} WHERE ${lineWhere} GROUP BY src.user_id) a LEFT JOIN users u ON u.id = a."userId"`),
  ]);
  const of = <K extends VisitSet["set"]>(set: K) => visitSets.filter(r => r.set === set);
  const versions = of("version"), byLine = of("line").map(r => ({ ...r, key: r.numberId })), byQueue = of("queue").map(r => ({ ...r, key: r.queueId }));
  const byDay = of("day"), bySlot = of("slot");
  const restatedAt = new Set(slotFlags.map(r => new Date(r.slot).getTime())), heldAt = new Set(held.map(h => h.slot.getTime()));

  const totals = sumVisits(versions);
  const firstTotals = firstRows.reduce((t, r) => ({ contacts: t.contacts + r.contacts, served: t.served + r.served, sumServedWaitMs: t.sumServedWaitMs + r.sumServedWaitMs,
    servedWaitN: t.servedWaitN + r.servedWaitN, servedBoundedN: t.servedBoundedN + r.servedBoundedN, unknownN: t.unknownN + r.unknownN }),
  { contacts: 0, served: 0, sumServedWaitMs: 0, servedWaitN: 0, servedBoundedN: 0, unknownN: 0 });
  // Each day's rows, found once: filtering every list for each of a year's days cost ~100 ms a read (stage 4d).
  const byDayIndex = <T extends { day: number | string }>(list: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of list) { const k = Number(r.day); const at = m.get(k); if (at) at.push(r); else m.set(k, [r]); }
    return (day: number) => m.get(day) ?? [];
  };
  const missedByDay = contactRows.filter(r => (MISSED_OUTCOMES as readonly string[]).includes(r.outcome)).map(r => ({ day: r.day, missed: r.contacts }));
  const visitsOn = byDayIndex(byDay), arrivalsOn = byDayIndex(arrivalsByDay), missedOn = byDayIndex(missedByDay);
  const sum = <T>(list: T[], pick: (r: T) => number) => list.reduce((t, r) => t + pick(r), 0);
  // Each slot's rows, found once: filtering every list for each of up to 800 slots cost more than the queries (stage 4d).
  const bySlotTime = <T extends { slot: Date | string }>(list: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of list) { const k = new Date(r.slot).getTime(); m.set(k, [...(m.get(k) ?? []), r]); }
    return (t: number) => m.get(t) ?? [];
  };
  const visitsAt = bySlotTime(bySlot), arrivalsAt = bySlotTime(arrivalsBySlot), missedAt = bySlotTime(missedBySlot);
  const contacts = contactFigures(contactRows);

  return {
    zone: w.zone,
    window: { range: w.range, from: w.from, to: w.to, start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString(), days: w.days.length, slotCount: w.slotCount },
    scope: { numberId: q.numberId ?? null, queueId: q.queueId ?? null,
      // A queue filter narrows queue figures only: arrivals, contacts, missed calls and the worklist belong to a line, not a queue.
      queueAppliesTo: ["totals", "perLine", "perQueue", "days", "slots", "firstContact"],
      // Agents are counted by line only: a queue filter leaves the agents table as it is.
      // Stage 4b: every line and queue the report may be narrowed to, calls or not, so the screen can offer a quiet line; and
      // each queue's T and S as set now — what new visits get (CV-2), and what the screen says when nothing has left yet.
      lines: [...labels.numbers].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label)),
      queues: [...labels.queues].map(([id, name]) => ({ id, name, ...labels.settings.get(id)! })).sort((a, b) => a.name.localeCompare(b.name)) },
    definitions: { ...definitionsOf(versions), ...DEFINITIONS },
    totals: visitFigures(totals),
    perLine: byLine.map(r => ({ numberId: r.key, label: labels.numbers.get(r.key) ?? (r.key ? r.key : "No line recorded"), figures: visitFigures(sumVisits([r])) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    perQueue: byQueue.map(r => ({ queueId: r.key, name: labels.queues.get(r.key) ?? (r.key ? r.key : "No queue recorded"), figures: visitFigures(sumVisits([r])) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    days: w.days.map((d, i) => {
      const v = sumVisits(visitsOn(i + 1));
      return { date: d.date, start: new Date(d.start).toISOString(), slots: d.slots, entered: v.entered, answered: v.answered, slMet: v.slMet,
        abandoned: v.abandoned, short: v.short, unserved: v.timedOut + v.rejectedEmpty + v.unknownExit,
        serviceLevel: visitFigures(v).serviceLevel, arrivals: sum(arrivalsOn(i + 1), r => r.arrivals), missed: sum(missedOn(i + 1), r => r.missed) };
    }),
    slots: withSlots ? Array.from({ length: w.slotCount }, (_, n) => {
      const start = w.start + n * SLOT_MS;
      const v = sumVisits(visitsAt(start));
      const a = arrivalsAt(start);
      return { start: new Date(start).toISOString(), inHours: inHours!.get(start) ?? null,
        arrivals: a.reduce((t, r) => t + r.arrivals, 0), outOfHours: a.reduce((t, r) => t + r.outOfHours, 0),
        entered: v.entered, answered: v.answered, slMet: v.slMet, abandoned: v.abandoned, short: v.short, unserved: v.timedOut + v.rejectedEmpty + v.unknownExit,
        missed: missedAt(start).reduce((t, r) => t + r.missed, 0),
        restated: restatedAt.has(start), held: heldAt.has(start) };
    }) : null,
    arrivals: { total: arrivalsByDay.reduce((t, r) => t + r.arrivals, 0), outOfHours: arrivalsByDay.reduce((t, r) => t + r.outOfHours, 0) },
    contacts: { total: contacts.contacts, byOutcome: contacts.byOutcome, byEndCause: contacts.byEndCause },
    missed: contacts.missed,
    worklist: worklistFigures(worklistRow[0] ?? { created: 0, done: 0, sumClearMs: 0, maxClearMs: null }),
    firstContact: { ...firstContactFigures(firstTotals), unknown: firstTotals.unknownN,
      perQueue: firstRows.map(r => ({ queueId: r.key, name: labels.queues.get(r.key) ?? (r.key ? r.key : "No queue recorded"), ...firstContactFigures(r), unknown: r.unknownN })) },
    // QM-1: the register of contacts that ended in a system failure. Cape cannot record that end cause yet, so the register is not measured.
    failureRegister: { measured: false, entries: [] as never[] },
    // D6: leads and admins see each agent's figures; listed by name, never ranked (no leaderboard).
    agents: agentFigures(agentRows),
    // Lag is how far behind the projector is on work it will do by itself. Calls it will not — failing (retrying with
    // backoff), quarantined by an operator, or held for a restatement run (LF-3) — are never folded into the lag
    // (review 4a I3): they are counted, and the figures above do not include them yet.
    quality: { bounded: totals.boundedN, unknown: totals.unknownN, projectorLagMs: state.lagMs, projectedThrough: state.through, logHead: state.head,
      failingItems: state.failing + state.failingSlots,
      notProjected: { calls: state.failing + state.quarantined + state.held, failing: state.failing, quarantined: state.quarantined, held: state.held,
        failingSlots: state.failingSlots },
      restatedSlots: restatedAt.size, heldSlots: heldAt.size },
  };
}
export type Report = Awaited<ReturnType<typeof readReport>>;

export const AGENT_USER_COLUMNS = "user_id, calls, segments, talk_ms, talk_n, unknown_n, hold_ms, wrap_ms, wrap_n, wrap_inferred_n, cleared";
export const AGENT_COLUMNS = `number_id, ${AGENT_USER_COLUMNS}`;
const AGENT_SUMS = sql.raw(`sum(calls)::float8 AS calls, sum(segments)::float8 AS segments, sum(talk_ms)::float8 AS "talkMs", sum(talk_n)::float8 AS "talkN",
  sum(unknown_n)::float8 AS "unknownN", sum(hold_ms)::float8 AS "holdMs", sum(wrap_ms)::float8 AS "wrapMs", sum(wrap_n)::float8 AS "wrapN",
  sum(wrap_inferred_n)::float8 AS "wrapInferredN", sum(cleared)::float8 AS cleared`);
export interface AgentSums { calls: number; segments: number; talkMs: number; talkN: number; unknownN: number; holdMs: number; wrapMs: number; wrapN: number;
  wrapInferredN: number; cleared: number }
/**
 * One row per agent with figures in the window, alphabetical by name (D6: no leaderboard — nothing here orders by a
 * figure). Talk sums the calls whose talk is known (`timed` of `calls`; `untimed` were not, never counted as 0); hold
 * is over the timed calls; wrap over the wraps that ended in the window, `inferred` of them ended by the grace or the
 * next call rather than a wrap-up. Averages are left to the reader of the sums, as every rate here (MP-3).
 */
export function agentFigures(rows: (AgentSums & { userId: string; name: string | null })[]) {
  return rows.map(r => ({ userId: r.userId, name: r.name ?? "Former user", calls: r.calls, segments: r.segments,
    talk: { ms: r.talkMs, timed: r.talkN, untimed: r.unknownN }, hold: { ms: r.holdMs },
    wrap: { ms: r.wrapMs, n: r.wrapN, inferred: r.wrapInferredN }, cleared: r.cleared }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.userId.localeCompare(b.userId));
}

export const clientArray = (clients: string[]) => sql`ARRAY[${clients.length ? sql.join(clients.map(c => sql`${c}`), sql`, `) : sql``}]::text[]`;

/**
 * The slots in the window that a held call's change would touch (LF-3): their
 * figures are as published, and a late change to them waits for a
 * restatement run. Read from the held calls (few; a partial index), not the slots.
 */
async function heldSlots(clientIds: string[], w: ReportWindow): Promise<{ clientId: string; slot: Date }[]> {
  if (!clientIds.length) return [];
  const rows = await db.execute<{ client_id: string; slot: Date }>(sql`SELECT DISTINCT i.client_id, h AS slot
    FROM report_dirty d JOIN interactions i ON i.id = d.interaction_id, unnest(d.held_slots) h
    WHERE d.held_since IS NOT NULL AND i.client_id = ANY(${clientArray(clientIds)})
      AND h >= ${iso(w.start)}::timestamptz AND h < ${iso(w.end)}::timestamptz`);
  return rows.map(r => ({ clientId: r.client_id, slot: new Date(r.slot) }));
}

/** The lines and queues a report over these clients may be narrowed to. */
export async function scopeIds(clientIds: string[]) {
  const l = await scopeLabels(clientIds);
  return { numbers: [...l.numbers.keys()], queues: [...l.queues.keys()] };
}

async function scopeLabels(clientIds: string[]) {
  type Settings = { slThresholdSeconds: number; shortAbandonSeconds: number };
  if (!clientIds.length) return { numbers: new Map<string, string>(), queues: new Map<string, string>(), settings: new Map<string, Settings>() };
  const [n, qs] = await Promise.all([
    db.select({ id: numbers.id, label: numbers.label }).from(numbers).where(inArray(numbers.clientId, clientIds)),
    db.select({ id: queues.id, name: queues.name, slThresholdSeconds: queues.slThresholdSeconds, shortAbandonSeconds: queues.shortAbandonSeconds })
      .from(queues).where(inArray(queues.clientId, clientIds)),
  ]);
  return { numbers: new Map(n.map(r => [r.id, r.label])), queues: new Map(qs.map(r => [r.id, r.name])),
    settings: new Map<string, Settings>(qs.map(r => [r.id, { slThresholdSeconds: r.slThresholdSeconds, shortAbandonSeconds: r.shortAbandonSeconds }])) };
}

/** Is each slot of the window inside line hours? The tenant calendar as configured now (`evaluateCalendar`); no calendar = always open. */
async function slotHours(clientIds: string[], w: ReportWindow): Promise<Map<number, boolean>> {
  const out = new Map<number, boolean>();
  const tenantId = await soleTenantId();
  const [cal] = tenantId && clientIds.length ? await db.select().from(calendars).where(eq(calendars.tenantId, tenantId)) : [];
  if (!cal) { for (let t = w.start; t < w.end; t += SLOT_MS) out.set(t, true); return out; }
  // The calendar's own zone decides its dates, which can differ from the window's by a day at either end.
  const from = addDays(w.from, -2), to = addDays(w.to, 2);
  const days = await db.select().from(calendarDays).where(and(eq(calendarDays.calendarId, cal.id), gte(calendarDays.date, from), lte(calendarDays.date, to)));
  const holidays = cal.holidaySet ? await db.select().from(publicHolidays)
    .where(and(eq(publicHolidays.holidaySet, cal.holidaySet), gte(publicHolidays.date, from), lte(publicHolidays.date, to))) : [];
  const spec: CalendarSpec = { id: cal.id, timeZone: cal.timeZone, weekly: cal.weekly, holidayRule: cal.holidayRule,
    days: new Map(days.map(d => [d.date, { kind: d.kind, intervals: d.intervals, reason: d.reason }])), holidays: new Map(holidays.map(h => [h.date, h.name])) };
  for (let t = w.start; t < w.end; t += SLOT_MS) out.set(t, evaluateCalendar(spec, new Date(t)).open);
  return out;
}

/**
 * Plan 02 P4's export: one row per slot × line × queue × configuration version, rates as numerator and denominator
 * columns, with what a spreadsheet needs to reproduce the report's labels (review 4a M6): the uncertain counts behind
 * SL's "at least" and the abandon rate's "at most", whether the slot was restated or has a held change waiting, and
 * the slot's start on the centre's own clock beside UTC.
 */
export async function exportRows(q: ReportQuery) {
  const w = q.window;
  const where = sql`b.client_id = ANY(${clientArray(q.clients)}) AND b.slot_start >= ${iso(w.start)}::timestamptz AND b.slot_start < ${iso(w.end)}::timestamptz${
    q.numberId !== undefined ? sql` AND b.number_id = ${q.numberId}` : sql``}${q.queueId !== undefined ? sql` AND b.queue_id = ${q.queueId}` : sql``}`;
  type Row = VisitSums & { slot: Date; clientId: string; numberId: string; queueId: string; slThresholdSeconds: number; shortAbandonSeconds: number; restated: boolean };
  const [list, held, labels] = await Promise.all([
    db.execute<Row & Record<string, unknown>>(sql`
      SELECT b.slot_start AS slot, b.client_id AS "clientId", b.number_id AS "numberId", b.queue_id AS "queueId", b.sl_threshold_s AS "slThresholdSeconds",
        b.short_s AS "shortAbandonSeconds", ${VISIT_SUMS}, bool_or(s.restated_at IS NOT NULL) AS restated
      FROM report_visit_buckets b LEFT JOIN report_slots s ON s.client_id = b.client_id AND s.slot_start = b.slot_start
      WHERE ${where} GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1, 3, 4, 5, 6, 2`),
    heldSlots(q.clients, w),
    scopeLabels(q.clients),
  ]);
  const heldAt = new Set(held.map(h => `${h.clientId}|${h.slot.getTime()}`));
  return [...list].map(r => {
    const f = visitFigures(sumVisits([r]));
    const slot = new Date(r.slot).getTime();
    return { slotStart: new Date(slot).toISOString(), slotStartLocal: localStamp(slot, w.zone),
      line: labels.numbers.get(r.numberId) ?? r.numberId, queue: labels.queues.get(r.queueId) ?? r.queueId,
      slThresholdSeconds: r.slThresholdSeconds, shortAbandonSeconds: r.shortAbandonSeconds, entered: f.entered, answered: f.answered,
      slNum: f.serviceLevel.num, slDen: f.serviceLevel.den, slBound: f.serviceLevel.bound, slUncertainN: r.slUncertainN,
      abandoned: f.abandoned, abandonDen: f.abandonRate.den, abandonBound: f.abandonRate.bound, abandonedUncertainN: r.abandonedUncertainN, short: f.short,
      timedOut: f.unserved.timedOut, rejectedEmpty: f.unserved.rejectedEmpty, unknownExit: f.unserved.unknownExit,
      sumWaitAnsweredMs: r.sumWaitAnsweredMs, answeredWaitN: r.answeredWaitN, sumWaitAbandonedMs: r.sumWaitAbandonedMs, abandonedWaitN: r.abandonedWaitN,
      longestWaitMs: f.longestWait.ms, longestWaitAtMost: f.longestWait.atMost, bounded: f.bounded, unknown: f.unknown,
      restated: r.restated === true, held: heldAt.has(`${r.clientId}|${slot}`) };
  });
}
