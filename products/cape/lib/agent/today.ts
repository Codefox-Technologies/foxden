import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { wrapupLabelSql } from "@/lib/campaigns/outcome-label";
import { reportingZone } from "@/lib/reports/reporting-zone";
import { localDateOf, localMidnight, slotStart } from "@/lib/reports/zone";

/**
 * "My day" for the console's Today strip (design pass Phase 3; roadmap ruling 2): the signed-in user's own calls
 * since local midnight in the reporting zone, whatever their role — an admin's or a lead's day is theirs too, unlike
 * `/api/calls`. One endpoint. Since stage 4c (plan 02 P5) it is read from the Reports projector, in the shape stage
 * 1d gave it: the calls from her agent facts (`report_agent_facts`), the totals from her agent buckets
 * (`report_agent_buckets`) — the same figures a lead sees for her on Reports, by construction.
 *
 * The definitions are `lib/reports/agents.ts`'s (plan 02 §P5): a call I took is my segments on it (agent legs with
 * confirmed media, not a consult I only advised on — ruling I2); talk runs from my join to my leave on our clock
 * (CL-7), minus the caller's confirmed holds while the call was mine; my leave is my own leave, the end of my room
 * (stage 1d: on Telnyx the caller's hang-up ends the room and my own leave often never arrives) or the call's close; a
 * join with no time on our clock is unknown talk, `null`, never 0 (MP-5) — the early participant read that confirms
 * most joins on Telnyx does record one, and is used. Segments of one call are one call; a transfer is one call for each
 * agent. A call belongs to the day my leave falls in (BK-4); one I am still on is listed (`endedAt: null`) and counted as
 * a call taken, its talk not yet (the buckets, and a lead's Reports, count it once I have left it). Plan 03 P2, a call I dialled: talk from the answer; a dial nobody answered is on the tape
 * (`connected: false`) but is no call taken and no talk (`totals.notConnected`). Callbacks cleared: worklist items I
 * marked done and callbacks (0038) I closed as done or called.
 */
export interface TodayCall {
  interactionId: string;
  direction: string;
  numberLabel: string | null;
  /** Where the call sits on the day: my first join, else when my first leg was minted (our clock). */
  at: string;
  joinedAt: string | null;
  /** My last leave; null while I am still on it or its leave is not applied. */
  endedAt: string | null;
  talkMs: number | null;
  heldMs: number | null;
  /** My own wrap-up's outcome (the latest), or null before I file it. */
  outcome: string | null;
  /** Stage 8b-2: its words in the set it was saved under (a campaign's own set too); null where the code names it. */
  outcomeLabel: string | null;
  /** The caller's confirmed holds while I was on the call. */
  holds: { from: string; to: string }[];
  /** Plan 03 P2: false for a call I dialled that nobody answered (no talk, no call taken). */
  connected: boolean;
}
export interface AgentToday {
  zone: string;
  since: string;
  calls: TodayCall[];
  /** From the projector's buckets: `talkMs` sums the calls whose talk is known; `talkUnknown` counts the rest. */
  totals: { calls: number; talkMs: number; talkUnknown: number; heldMs: number; callbacksCleared: number; notConnected: number };
}

type FactRow = { interaction_id: string; direction: string; number_label: string | null; at: Date; joined_at: Date | null; left_at: Date | null;
  talk_ms: number | null; hold_ms: number | null; outcome: string | null; outcome_label: string | null; holds: { from: string; to: string }[]; connected: boolean };
const iso = (v: Date | string | number) => new Date(v).toISOString();

export async function agentToday(userId: string, now: number = Date.now()): Promise<AgentToday> {
  const zone = await reportingZone();
  const since = localMidnight(localDateOf(now, zone), zone);
  const from = iso(since), until = iso(now);
  // Calls whose leave fell today, and the ones still open that started today; my totals from my buckets since midnight
  // (midnight is a slot boundary: a zone off the quarter hour is no reporting zone, BK-1) to the slot holding now.
  const [facts, [sums]] = await Promise.all([
    db.execute<FactRow>(sql`SELECT f.interaction_id, f.direction, n.label AS number_label, f.at, f.joined_at, f.left_at,
        f.talk_ms::float8 AS talk_ms, f.hold_ms::float8 AS hold_ms, f.outcome, f.holds, f.connected,
        (SELECT ${wrapupLabelSql(sql`e`)} FROM call_events e WHERE e.interaction_id = f.interaction_id AND e.type = 'wrapup.recorded'
          AND e.payload->>'outcome' = f.outcome ORDER BY e.log_position DESC LIMIT 1) AS outcome_label
      FROM report_agent_facts f LEFT JOIN numbers n ON n.id = NULLIF(f.number_id, '')
      WHERE f.user_id = ${userId} AND ((f.slot_start >= ${from}::timestamptz AND f.slot_start <= ${until}::timestamptz)
        OR (f.left_at IS NULL AND f.at >= ${from}::timestamptz AND f.at <= ${until}::timestamptz))
      ORDER BY f.at, f.interaction_id`),
    db.execute<{ calls: number; talk_ms: number; unknown_n: number; hold_ms: number; cleared: number }>(sql`SELECT
        COALESCE(sum(calls), 0)::float8 AS calls, COALESCE(sum(talk_ms), 0)::float8 AS talk_ms, COALESCE(sum(unknown_n), 0)::float8 AS unknown_n,
        COALESCE(sum(hold_ms), 0)::float8 AS hold_ms, COALESCE(sum(cleared), 0)::float8 AS cleared
      FROM report_agent_buckets WHERE user_id = ${userId} AND slot_start >= ${from}::timestamptz AND slot_start <= ${iso(slotStart(now))}::timestamptz`),
  ]);
  const calls: TodayCall[] = facts.map(f => ({ interactionId: f.interaction_id, direction: f.direction, numberLabel: f.number_label, at: iso(f.at),
    joinedAt: f.joined_at === null ? null : iso(f.joined_at), endedAt: f.left_at === null ? null : iso(f.left_at),
    talkMs: f.talk_ms === null ? null : Number(f.talk_ms), heldMs: f.hold_ms === null ? null : Number(f.hold_ms), outcome: f.outcome,
    outcomeLabel: f.outcome === null ? null : f.outcome_label, holds: f.holds ?? [], connected: f.connected }));
  // A call I am still on is a call taken today (as stage 1d counted it); the buckets count it once I have left it (BK-4).
  const open = calls.filter(c => c.endedAt === null && c.connected).length;
  return {
    zone, since: from, calls,
    totals: { calls: sums.calls + open, talkMs: sums.talk_ms, talkUnknown: sums.unknown_n, heldMs: sums.hold_ms, callbacksCleared: sums.cleared,
      notConnected: calls.filter(c => !c.connected).length },
  };
}
