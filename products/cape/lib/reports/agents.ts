import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { wrapupSecondsSql } from "@/lib/engine/voicemail";
import { slotStart } from "./zone";

/**
 * No provider time is used in a metric: joins and leaves are on our clock. A join with no time on our clock makes
 * talk unknown (`null`), never 0. A colleague who took the call from a consult starts at `target_took_at`. On Telnyx
 * her own leave often never arrives, so the room's end, then the call's close, stand in for it.
 */
export interface AgentFact {
  interactionId: string; userId: string; tenantId: string; clientId: string; numberId: string; direction: string;
  connected: boolean; segments: number; at: Date; joinedAt: Date | null; leftAt: Date | null; slotStart: Date | null;
  talkMs: number | null; holdMs: number | null; holds: { from: string; to: string }[];
  wrapMs: number | null; wrapSlot: Date | null; wrapInferred: boolean; outcome: string | null;
}
export interface ClearedFact { itemId: string; interactionId: string; tenantId: string; clientId: string; numberId: string; userId: string;
  kind: "worklist" | "callback"; slotStart: Date }

const ms =(v: Date | string) => new Date(v).getTime();
const msOrNull = (v: Date | string | null) => v === null ? null : ms(v);
const iso = (t: number) => new Date(t).toISOString();

type Interaction = { tenant_id: string; client_id: string; direction: string; number_id: string | null; closed_recorded_at: Date | null };
type SegmentRow = { leg_id: string; user_id: string; started_at: Date; joined_obs: Date | null; joined_read: Date | null; left_at: Date | null;
  took_at: Date | null };

export async function agentFactsOf(tx: Tx, interactionId: string, i: Interaction, now: number):
  Promise<{ agents: AgentFact[]; cleared: ClearedFact[]; wakeAt: number | null }> {
  const segments = await tx.execute<SegmentRow>(sql`
    SELECT l.id AS leg_id, s.user_id, l.started_at,
      (SELECT min(o.applied_at) FROM observations o WHERE o.interaction_id = l.interaction_id AND o.leg_id = l.id
        AND o.type = 'member.joined' AND o.applied_at IS NOT NULL) AS joined_obs,
      (SELECT min(e.recorded_at) FROM call_events e WHERE e.interaction_id = l.interaction_id AND e.type = 'agent.join_read'
        AND e.payload->>'legId' = l.id AND e.payload->>'outcome' = 'confirmed') AS joined_read,
      (SELECT min(o.applied_at) FROM observations o WHERE o.interaction_id = l.interaction_id AND o.applied_at IS NOT NULL
        AND ((o.leg_id = l.id AND o.type IN ('member.left', 'leg.ended'))
          OR (o.type = 'session.ended' AND o.media_session_id IN (SELECT a.media_session_id FROM admissions a
            WHERE a.interaction_id = l.interaction_id AND a.leg_id = l.id)))) AS left_at,
      (SELECT max(ct.target_took_at) FROM consults ct WHERE ct.target_leg_id = l.id) AS took_at
    FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
    WHERE l.interaction_id = ${interactionId} AND l.role = 'agent'
      -- Ruling I2: a consult she only advised on is not a call she took.
      AND NOT EXISTS (SELECT 1 FROM consults co WHERE co.target_leg_id = l.id AND co.target_took_at IS NULL)
      AND (EXISTS (SELECT 1 FROM observations o WHERE o.interaction_id = l.interaction_id AND o.leg_id = l.id
          AND o.type = 'member.joined' AND o.applied_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM admissions a JOIN operations op ON op.id = a.operation_id
          WHERE a.interaction_id = l.interaction_id AND a.leg_id = l.id AND a.role = 'agent' AND op.state = 'effected'))
    ORDER BY l.started_at, l.id`);
  const cleared = await clearedOf(tx, interactionId, i);
  if (!segments.length) return { agents: [], cleared, wakeAt: null };

  const [answer] = i.direction === "outbound" ? await tx.execute<{ at: Date | null }>(sql`SELECT min(a.answered_at) AS at FROM outbound_attempts a
    WHERE a.interaction_id = ${interactionId} AND a.result_detail IS DISTINCT FROM 'answered-without-agent'`) : [];
  const answered = answer ? msOrNull(answer.at) : null;
  const spans = await tx.execute<{ held: Date; unheld: Date | null }>(sql`SELECT held_confirmed_at AS held,
    coalesce(unheld_confirmed_at, closed_at) AS unheld FROM hold_spans WHERE interaction_id = ${interactionId} AND held_confirmed_at IS NOT NULL
    ORDER BY held_confirmed_at`);
  const wrapups = await tx.execute<{ leg_id: string; outcome: string | null; at: Date }>(sql`SELECT e.payload->>'legId' AS leg_id,
    e.payload->>'outcome' AS outcome, e.recorded_at AS at FROM call_events e
    WHERE e.interaction_id = ${interactionId} AND e.type IN ('wrapup.recorded', 'wrapup.skipped') ORDER BY e.log_position`);

  const [window] = await tx.execute<{ seconds: number }>(sql`SELECT ${wrapupSecondsSql(i.tenant_id)} AS seconds`);
  const wrapGraceMs = Number(window.seconds) * 1000;

  const outbound = i.direction === "outbound", connected = !outbound || answered !== null;
  const callEnd = msOrNull(i.closed_recorded_at);
  const byUser = new Map<string, SegmentRow[]>();
  for (const s of segments) byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]);

  const agents: AgentFact[] = [];
  let wakeAt: number | null = null;
  for (const [userId, mine] of byUser) {
    let talk: number | null = 0, held: number | null = 0, open = false, left: number | null = null, joinedAt: number | null = null;
    const holds: { from: string; to: string }[] = [];
    for (const [k, s] of mine.entries()) {
      const join = [msOrNull(s.joined_obs), msOrNull(s.joined_read)].filter((t): t is number => t !== null);
      let start: number | null = join.length ? Math.min(...join) : null;
      if (start !== null && s.took_at !== null) start = Math.max(start, ms(s.took_at));
      if (start !== null && outbound) start = connected ? Math.max(start, answered!) : null;
      // A leg cannot outlast the next one she took on this call (a re-attach is minted after the old leg is gone), nor the call.
      const next = k + 1 < mine.length ? ms(mine[k + 1].started_at) : null;
      const leave = s.left_at !== null ? ms(s.left_at) : next ?? callEnd;
      const end = leave !== null && next !== null ? Math.min(leave, next) : leave;
      if (end === null) open = true; else left = Math.max(left ?? end, end);
      if (joinedAt === null && start !== null) joinedAt = start;
      if (start === null || end === null) { talk = null; held = null; continue; }
      let h = 0;
      for (const span of spans) {
        const a = Math.max(ms(span.held), start), b = Math.min(span.unheld === null ? end : ms(span.unheld), end);
        if (b > a) { h += b - a; holds.push({ from: iso(a), to: iso(b) }); }
      }
      if (held !== null) held += h;
      if (talk !== null) talk += Math.max(0, end - start - h);
    }
    if (!connected) { talk = 0; held = null; }
    const legIds = new Set(mine.map(s => s.leg_id));
    const own = wrapups.filter(w => legIds.has(w.leg_id));
    const first = mine[0];
    // Where the call sits on her tape: her talk's start, else her first join, else when her first leg was minted.
    const joins = mine.flatMap(s => [msOrNull(s.joined_obs), msOrNull(s.joined_read)]).filter((t): t is number => t !== null);
    const at = joinedAt ?? (joins.length ? Math.min(...joins) : ms(first.started_at));
    const leftAt = open ? null : left;
    let wrapMs: number | null = null, wrapEnd: number | null = null, wrapInferred = false;
    if (connected && leftAt !== null) {
      const wrapped = own.map(w => ms(w.at)).filter(t => t >= leftAt).sort((a, b) => a - b)[0] ?? null;
      const grace = leftAt + wrapGraceMs;
      const next = await nextLegOf(tx, userId, interactionId, leftAt, wrapGraceMs);
      const ends = [wrapped, next, grace <= now ? grace : null].filter((t): t is number => t !== null);
      if (ends.length) {
        wrapEnd = Math.min(...ends);
        wrapMs = wrapEnd - leftAt;
        wrapInferred = wrapEnd !== wrapped;
      } else wakeAt = Math.min(wakeAt ?? grace, grace);
    }
    agents.push({ interactionId, userId, tenantId: i.tenant_id, clientId: i.client_id, numberId: i.number_id ?? "", direction: i.direction, connected,
      segments: mine.length, at: new Date(at), joinedAt: joinedAt === null ? null : new Date(joinedAt), leftAt: leftAt === null ? null : new Date(leftAt),
      slotStart: leftAt === null ? null : new Date(slotStart(leftAt)), talkMs: !connected ? 0 : open ? null : talk, holdMs: open ? null : held,
      holds: holds.sort((a, b) => a.from.localeCompare(b.from)), wrapMs, wrapSlot: wrapEnd === null ? null : new Date(slotStart(wrapEnd)), wrapInferred,
      outcome: own.filter(w => w.outcome !== null).at(-1)?.outcome ?? null });
  }
  return { agents: agents.sort((a, b) => a.userId.localeCompare(b.userId)), cleared, wakeAt };
}

async function nextLegOf(tx: Tx, userId: string, interactionId: string, after: number, graceMs: number): Promise<number | null> {
  const [row] = await tx.execute<{ at: Date | null }>(sql`SELECT min(l.started_at) AS at FROM legs l
    JOIN agent_sessions s ON s.id = l.agent_session_id
    WHERE s.user_id = ${userId} AND l.role = 'agent' AND l.interaction_id <> ${interactionId}
      AND l.started_at > ${iso(after)}::timestamptz AND l.started_at <= ${iso(after + graceMs)}::timestamptz`);
  return row ? msOrNull(row.at) : null;
}

async function clearedOf(tx: Tx, interactionId: string, i: Interaction): Promise<ClearedFact[]> {
  const rows = await tx.execute<{ id: string; kind: "worklist" | "callback"; number_id: string | null; user_id: string; at: Date }>(sql`
    SELECT id, 'worklist' AS kind, number_id, done_by AS user_id, done_at AS at FROM worklist_items
      WHERE interaction_id = ${interactionId} AND done_by IS NOT NULL AND done_at IS NOT NULL
    UNION ALL
    SELECT id, 'callback', number_id, closed_by, closed_at FROM callbacks
      WHERE interaction_id = ${interactionId} AND state = 'closed' AND close_reason IN ('done', 'called') AND closed_by IS NOT NULL
    ORDER BY 1`);
  return rows.map(r => ({ itemId: r.id, interactionId, tenantId: i.tenant_id, clientId: i.client_id, numberId: i.number_id ?? r.number_id ?? "",
    userId: r.user_id, kind: r.kind, slotStart: new Date(slotStart(ms(r.at))) }));
}

export async function agentBucketsOf(tx: Tx, tenantId: string, clientId: string, slot: Date) {
  const at = slot.toISOString();
  const rows = await tx.execute<{ user_id: string; number_id: string; calls: number; segments: number; talk_ms: number; talk_n: number; unknown_n: number;
    hold_ms: number; wrap_ms: number; wrap_n: number; wrap_inferred_n: number; cleared: number }>(sql`
    SELECT user_id, number_id, sum(calls)::int AS calls, sum(segments)::int AS segments, sum(talk_ms)::float8 AS talk_ms, sum(talk_n)::int AS talk_n,
      sum(unknown_n)::int AS unknown_n, sum(hold_ms)::float8 AS hold_ms, sum(wrap_ms)::float8 AS wrap_ms, sum(wrap_n)::int AS wrap_n,
      sum(wrap_inferred_n)::int AS wrap_inferred_n, sum(cleared)::int AS cleared FROM (
      SELECT user_id, number_id, 1 AS calls, segments, coalesce(talk_ms, 0) AS talk_ms, (talk_ms IS NOT NULL)::int AS talk_n,
        (talk_ms IS NULL)::int AS unknown_n, coalesce(hold_ms, 0) AS hold_ms, 0 AS wrap_ms, 0 AS wrap_n, 0 AS wrap_inferred_n, 0 AS cleared
        FROM report_agent_facts WHERE client_id = ${clientId} AND slot_start = ${at}::timestamptz AND connected
      UNION ALL
      SELECT user_id, number_id, 0, 0, 0, 0, 0, 0, wrap_ms, 1, wrap_inferred::int, 0
        FROM report_agent_facts WHERE client_id = ${clientId} AND wrap_slot = ${at}::timestamptz
      UNION ALL
      SELECT user_id, number_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 FROM report_cleared_facts WHERE client_id = ${clientId} AND slot_start = ${at}::timestamptz
    ) x GROUP BY user_id, number_id`);
  return rows.map(r => ({ tenantId, clientId, userId: r.user_id, numberId: r.number_id, slotStart: slot, calls: r.calls, segments: r.segments,
    talkMs: Number(r.talk_ms), talkN: r.talk_n, unknownN: r.unknown_n, holdMs: Number(r.hold_ms), wrapMs: Number(r.wrap_ms), wrapN: r.wrap_n,
    wrapInferredN: r.wrap_inferred_n, cleared: r.cleared }));
}
