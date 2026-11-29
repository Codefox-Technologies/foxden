import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { STAFFED_HEARTBEAT_SECONDS, wrapupSecondsSql } from "@/lib/engine/voicemail";
import { pendingOfflineJsonSql, type PendingOffline } from "@/lib/engine/agent-status";
import { noWrapUpSql } from "@/lib/outbound/sql";
import { pauseStateSql } from "@/lib/engine/recording-pause";

/**
 * The team lead's live agent list (`03` §2.3, M1 subset: state and time in
 * state; `00` §5 M1 team-lead column). Read-only, from the same facts the
 * engine decides on:
 *
 *  - `on-call` — the agent's current console session holds an admitted agent
 *    leg in a live call (the `onCallSql` test forced offline refuses on);
 *  - `ringing` — an accepted offer whose browser leg is still joining (an
 *    unspent join token);
 *  - `wrap-up` — their last call closed within the tenant's wrap-up window
 *    (`tenants.wrapup_seconds`, 0080: the same window MW-2 counts as staffed) and no
 *    wrap-up has been recorded for it yet;
 *  - `available` — a current session whose console polled within
 *    `STAFFED_HEARTBEAT_SECONDS` (MW-2's staffed test);
 *  - `offline` — no current session, or a console that has stopped polling.
 *
 * M1 has no agent-set Away status yet (`03` §1.3), so there is none here.
 * Deactivated and invitation-pending accounts are not agents and are left out.
 *
 * `lineLabel` (design pass phase 6): for a ringing or on-call agent, the label
 * of the number the caller dialled, read from the call's committed plan at
 * read time (a relabelled number reads through). Null in every other state,
 * and when the call has no plan or its number no label.
 *
 * `lineDown` (stage 1e): an agent whose console said its phone line dropped
 * (`agent.line_lost`, the EC watchdog's `noteLine`, which also clears the
 * heartbeat) is still `offline` — not taking calls, not staffing the line —
 * but the lead sees why: the console's reason and when it dropped. Only while
 * that is the latest line event of the agent's current session; restored, a
 * new session, or a call clears it.
 *
 * `recordingPaused` (0047, stage 5d): an on-call agent's call has its recording paused for sensitive details — since
 * when, and whether the provider's read-back has proven it (the Team card says "Recording paused 1:12").
 *
 * `away` (0037, plan 04 Phase 1): an agent whose current session two missed
 * offers set Away (missed calls). Their console still polls, but they are
 * offered nothing new until they press "I'm back" or a lead resets them;
 * `away.misses` is the count that did it. A call or a ringing offer still
 * reads as the call.
 */
export type AgentState = "offline" | "available" | "away" | "ringing" | "on-call" | "wrap-up";
export interface LeadAgent { userId: string; name: string; state: AgentState; since: string; interactionId: string | null;
  /** A forced offline queued until the agent's call and wrap-up end (0016). */
  pendingOffline: PendingOffline | null;
  /** The dialled number's label, for a ringing or on-call agent only. */
  lineLabel: string | null;
  /** Offline because the console's phone line dropped: its reason (null when it gave none) and when. */
  lineDown: { reason: string | null; since: string } | null;
  /** 0037: Away (missed calls) since, and the misses in a row that set it; null otherwise. */
  away: { since: string; misses: number } | null;
  /** 0047 (stage 5d): the call's recording is paused for sensitive details — since when, and what the read-back proved. */
  recordingPaused: { since: string; state: "pausing" | "paused" | "unverified" | "resuming" } | null }

export async function listAgents(): Promise<LeadAgent[]> {
  const rows = await db.execute<{ user_id: string; name: string; created_at: Date; session_id: string | null; started_at: Date | null;
    heartbeat_at: Date | null; last_ended_at: Date | null; call_id: string | null; call_since: Date | null; ring_id: string | null; ring_since: Date | null;
    last_id: string | null; last_closed_at: Date | null; wrapped_at: Date | null; pending_offline: PendingOffline | null; line_label: string | null;
    line_type: string | null; line_reason: string | null; line_at: Date | null; away_since: Date | null; misses: number | null; now: Date;
    paused_since: Date | null; paused_state: "pausing" | "paused" | "unverified" | "resuming" | null; wrapup_s: number | null }>(sql`
    SELECT u.id AS user_id, COALESCE(NULLIF(u.name, ''), u.email) AS name, u.created_at, s.id AS session_id, s.started_at, s.last_heartbeat_at AS heartbeat_at,
      (SELECT max(o.ended_at) FROM agent_sessions o WHERE o.user_id = u.id AND o.state = 'ended') AS last_ended_at,
      c.interaction_id AS call_id, c.since AS call_since, r.interaction_id AS ring_id, r.created_at AS ring_since,
      w.interaction_id AS last_id, w.closed_at AS last_closed_at,
      (SELECT max(e.recorded_at) FROM call_events e WHERE e.interaction_id = w.interaction_id AND e.type = 'wrapup.recorded'
        AND e.payload->>'agentSessionId' = s.id) AS wrapped_at,
      ${pendingOfflineJsonSql(sql`u.id`)} AS pending_offline,
      (SELECT n.label FROM call_events e JOIN numbers n ON n.id = e.payload->>'numberId'
        WHERE e.interaction_id = COALESCE(c.interaction_id, r.interaction_id) AND e.type IN ('inbound.plan_committed', 'outbound.dial_committed')
        ORDER BY e.log_position LIMIT 1) AS line_label,
      ln.type AS line_type, ln.reason AS line_reason, ln.recorded_at AS line_at, s.away_since, s.consecutive_misses AS misses,
      clock_timestamp() AS now, rp.pause_requested_at AS paused_since, rp.state AS paused_state,
      ${wrapupSecondsSql(sql`s.tenant_id`)} AS wrapup_s
    FROM users u
    LEFT JOIN agent_sessions s ON s.user_id = u.id AND s.state = 'active'
    LEFT JOIN LATERAL (SELECT a.interaction_id, l.started_at AS since FROM admissions a JOIN legs l ON l.id = a.leg_id JOIN interactions i ON i.id = a.interaction_id
      WHERE l.agent_session_id = s.id AND a.role = 'agent' AND a.state = 'admitted' AND i.state = 'live' AND l.state <> 'ended'
      ORDER BY l.started_at DESC LIMIT 1) c ON TRUE
    LEFT JOIN LATERAL (SELECT jt.interaction_id, jt.created_at FROM join_tokens jt
      WHERE jt.agent_session_id = s.id AND jt.used_at IS NULL AND jt.expires_at > clock_timestamp() ORDER BY jt.created_at DESC LIMIT 1) r ON TRUE
    LEFT JOIN LATERAL (SELECT l.interaction_id, i.closed_at FROM legs l JOIN interactions i ON i.id = l.interaction_id
      WHERE l.agent_session_id = s.id AND l.role = 'agent' AND i.state = 'closed' AND NOT ${noWrapUpSql(sql`l.interaction_id`)}
      ORDER BY i.closed_at DESC LIMIT 1) w ON TRUE
    -- 0047 (stage 5d): the call's open recording pause, whoever pressed it.
    LEFT JOIN LATERAL (SELECT p.pause_requested_at, ${pauseStateSql(sql`p`)} AS state FROM recording_pauses p
      WHERE p.interaction_id = c.interaction_id AND p.closed_at IS NULL ORDER BY p.pause_requested_at DESC LIMIT 1) rp ON TRUE
    LEFT JOIN LATERAL (SELECT e.type, e.payload->>'reason' AS reason, e.recorded_at FROM call_events e
      WHERE e.type IN ('agent.line_lost', 'agent.line_restored') AND e.payload->>'agentSessionId' = s.id
      ORDER BY e.log_position DESC LIMIT 1) ln ON TRUE
    WHERE u.deactivated_at IS NULL AND (u.invited_at IS NULL OR u.invite_accepted_at IS NOT NULL)
    ORDER BY name, u.id`);
  return rows.map(r => {
    const iso = (d: Date | null | undefined) => new Date(d ?? r.created_at).toISOString();
    const now = new Date(r.now).getTime();
    const away = r.session_id && r.away_since ? { since: iso(r.away_since), misses: Number(r.misses ?? 0) } : null;
    const base = { userId: r.user_id, name: r.name, pendingOffline: r.pending_offline ?? null, lineLabel: null, lineDown: null, away, recordingPaused: null };
    if (!r.session_id) return { ...base, state: "offline", since: iso(r.last_ended_at), interactionId: null };
    if (r.call_id) return { ...base, state: "on-call", since: iso(r.call_since), interactionId: r.call_id, lineLabel: r.line_label ?? null,
      recordingPaused: r.paused_since && r.paused_state ? { since: iso(r.paused_since), state: r.paused_state } : null };
    if (r.ring_id) return { ...base, state: "ringing", since: iso(r.ring_since), interactionId: r.ring_id, lineLabel: r.line_label ?? null };
    const closed = r.last_closed_at ? new Date(r.last_closed_at).getTime() : null;
    const wrapMs = Number(r.wrapup_s) * 1000;
    const inWrapUp = closed !== null && !r.wrapped_at && now - closed < wrapMs;
    if (inWrapUp) return { ...base, state: "wrap-up", since: iso(r.last_closed_at), interactionId: r.last_id };
    const heartbeat = r.heartbeat_at ? new Date(r.heartbeat_at).getTime() : null;
    if (heartbeat === null || now - heartbeat > STAFFED_HEARTBEAT_SECONDS * 1000) {
      if (r.line_type === "agent.line_lost" && r.line_at)
        return { ...base, state: "offline", since: iso(r.line_at), interactionId: null, lineDown: { reason: r.line_reason ?? null, since: iso(r.line_at) } };
      return { ...base, state: "offline", since: iso(r.heartbeat_at ?? r.started_at), interactionId: null };
    }
    if (away) return { ...base, state: "away", since: away.since, interactionId: null };
    // Available since the later of: the session began, the last wrap-up, the wrap-up grace running out.
    const marks = [r.started_at, r.wrapped_at, closed !== null ? new Date(closed + wrapMs) : null]
      .filter((d): d is Date => !!d).map(d => new Date(d).getTime()).filter(t => t <= now);
    return { ...base, state: "available", since: new Date(Math.max(...marks, new Date(r.started_at!).getTime())).toISOString(), interactionId: null };
  });
}
