import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { displayCallerNumber } from "@/lib/calls/display";
import { waitingForAnAgentSql } from "@/lib/engine/assign";
import { assignmentDeadline } from "@/lib/engine/assign-rules";

/**
 * The lead's Waiting strip (plan 04 Phase 1): one row per caller waiting in a queue right now — every live call with a
 * waiting visit, in the order agents are offered them (priority, then the age the visit keeps). Read-only, from the
 * facts the engine decides on:
 *
 *  - `waitingSince`: the age the visit keeps (`COALESCE(ordering_at, entered_at)`), so a caller sent back to the queue
 *    shows their whole wait; `maxWaitAt`: when max wait sends them to voicemail;
 *  - `state`: `waiting` — in the room, nobody joining, no transfer: it can be assigned or taken; `connecting` — an agent
 *    accepted and is joining (`connectingTo`); `joining` — the caller is not confirmed in the room yet, or is in a
 *    transfer;
 *  - `assignment`: the lead's open assignment, with whom it is for and when it lapses (`deadline`).
 *
 * Leads see every client (no per-lead scope yet, `lib/lead/scope.ts` is M4's seam).
 */
export interface WaitingCaller {
  visitId: string; interactionId: string; clientName: string; lineLabel: string | null; callerNumber: string | null;
  waitingSince: string; maxWaitAt: string; priority: number;
  state: "waiting" | "connecting" | "joining"; connectingTo: string | null;
  assignment: { id: string; kind: "assign" | "pull"; targetUserId: string; targetName: string; byName: string; delivered: boolean; deadline: string } | null;
}

export async function listWaiting(): Promise<{ now: string; callers: WaitingCaller[] }> {
  const rows = await db.execute<{ visit_id: string; interaction_id: string; client_name: string; line_label: string | null; e164: string | null;
    waiting_since: Date; max_wait_at: Date; priority: number; waiting: boolean; connecting_to: string | null;
    oas_id: string | null; oas_kind: "assign" | "pull" | null; target_user_id: string | null; target_name: string | null; by_name: string | null;
    created_at: Date | null; delivered_at: Date | null; now: Date }>(sql`
    SELECT v.id AS visit_id, v.interaction_id, c.name AS client_name,
      (SELECT n.label FROM call_events e JOIN numbers n ON n.id = e.payload->>'numberId'
        WHERE e.interaction_id = i.id AND e.type = 'inbound.plan_committed' ORDER BY e.log_position LIMIT 1) AS line_label,
      (SELECT cn.e164 FROM caller_numbers cn WHERE cn.interaction_id = i.id AND cn.number_class = 'presented') AS e164,
      COALESCE(v.ordering_at, v.entered_at) AS waiting_since, v.entered_at + v.max_wait_seconds * interval '1 second' AS max_wait_at, v.priority,
      ${waitingForAnAgentSql(sql`i.id`, sql`i.routing_generation`)} AS waiting,
      (SELECT COALESCE(NULLIF(u.name, ''), u.email) FROM join_tokens jt JOIN agent_sessions s ON s.id = jt.agent_session_id JOIN users u ON u.id = s.user_id
        WHERE jt.interaction_id = i.id AND jt.used_at IS NULL AND jt.expires_at > clock_timestamp() ORDER BY jt.created_at DESC LIMIT 1) AS connecting_to,
      a.id AS oas_id, a.kind AS oas_kind, a.target_user_id, COALESCE(NULLIF(tu.name, ''), tu.email) AS target_name,
      COALESCE(NULLIF(bu.name, ''), bu.email) AS by_name, a.created_at, a.delivered_at, clock_timestamp() AS now
    FROM queue_visits v JOIN interactions i ON i.id = v.interaction_id AND i.state = 'live'
    JOIN clients c ON c.id = v.client_id
    LEFT JOIN offer_assignments a ON a.interaction_id = i.id AND a.state = 'offered'
    LEFT JOIN users tu ON tu.id = a.target_user_id LEFT JOIN users bu ON bu.id = a.by_user_id
    WHERE v.state = 'waiting'
    ORDER BY v.priority DESC, COALESCE(v.ordering_at, v.entered_at), v.id LIMIT 100`);
  return {
    now: (rows[0] ? new Date(rows[0].now) : new Date()).toISOString(),
    callers: rows.map(r => ({
      visitId: r.visit_id, interactionId: r.interaction_id, clientName: r.client_name, lineLabel: r.line_label,
      callerNumber: r.e164 ? displayCallerNumber(r.e164) : null,
      waitingSince: new Date(r.waiting_since).toISOString(), maxWaitAt: new Date(r.max_wait_at).toISOString(), priority: Number(r.priority),
      state: r.waiting ? "waiting" : r.connecting_to ? "connecting" : "joining", connectingTo: r.waiting ? null : r.connecting_to,
      assignment: r.oas_id ? { id: r.oas_id, kind: r.oas_kind!, targetUserId: r.target_user_id!, targetName: r.target_name ?? "", byName: r.by_name ?? "",
        delivered: !!r.delivered_at, deadline: assignmentDeadline(new Date(r.created_at!), r.delivered_at ? new Date(r.delivered_at) : null).toISOString() } : null,
    })),
  };
}
