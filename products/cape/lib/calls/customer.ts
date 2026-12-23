import { sql, type SQL } from "drizzle-orm";
import { UNANSWERED_OUTBOUND_OUTCOMES } from "@/lib/outbound/outcomes";

/**
 * One reading of which calls another product hears of, shared by Fennec's deliveries, the suite feed and Library's read. Each is a
 * fragment over `i` (the interaction), `cn` (its `caller_numbers` row, LEFT JOINed) or `f` (its client's `fennec_links` row).
 */

/**
 * The one switch that lets a client's new calls leave Cape: the link is on and the call closed at or after it went on. A call that
 * closed while it was off never leaves; one already told stays told (`interactions.suite_org_id`).
 */
export const fennecLinkOnSql = sql`f.enabled AND i.closed_at >= f.enabled_at`;

/**
 * Not internal (the other party one of this instance's own lines; the harness's self-dial number is a customer), and, outbound,
 * actually placed.
 */
export const customerCallSql = (selfDialE164: string | null): SQL => sql`NOT (cn.number_class = 'presented' AND cn.e164 IS DISTINCT FROM ${selfDialE164}
    AND EXISTS (SELECT 1 FROM numbers n WHERE n.e164 = cn.e164))
  AND (i.direction = 'inbound' OR EXISTS (SELECT 1 FROM outbound_attempts a WHERE a.interaction_id = i.id AND a.placement IN ('placed', 'unknown')))`;

/** One fragment, so the "never send to AI" list cannot mean one thing to AI and another to Library. */
export const neverSendSql = sql`EXISTS (SELECT 1 FROM caller_numbers c JOIN ai_never_send x ON x.e164 = c.e164 AND x.tenant_id = i.tenant_id
        WHERE c.interaction_id = i.id)`;

const NO_WRAPUP_AFTER_MINUTES = 60;
const RECORDING_WAIT_MINUTES = 15;

/** The agent-joined test of the Reports projector (`lib/reports/agents.ts`): her leg with confirmed media, not a consult she only advised on. */
const agentTookSql = sql`EXISTS (SELECT 1 FROM legs l WHERE l.interaction_id = i.id AND l.role = 'agent'
  AND NOT EXISTS (SELECT 1 FROM consults co WHERE co.target_leg_id = l.id AND co.target_took_at IS NULL)
  AND (EXISTS (SELECT 1 FROM observations o WHERE o.interaction_id = l.interaction_id AND o.leg_id = l.id AND o.type = 'member.joined' AND o.applied_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM admissions a JOIN operations op ON op.id = a.operation_id
      WHERE a.interaction_id = l.interaction_id AND a.leg_id = l.id AND a.role = 'agent' AND op.state = 'effected')))`;

/**
 * What settled a closed call's wrap-up, in this order, or NULL while it may still come: its owner's wrap-up saved, an outbound call
 * nobody answered, an inbound call no agent took, its owner pressed Skip, or an hour past its end.
 */
export const wrapUpSettledSql = sql`CASE
        -- The wrap-up of the agent who owned the call at its close (TX-10: owner_user_id, null while only one agent was on
        -- it), whenever it was saved: an agent who hung up may save hers before the caller's end reaches Cape (P5, 15 Oct).
        WHEN EXISTS (SELECT 1 FROM call_events e JOIN agent_sessions ws ON ws.id = e.payload->>'agentSessionId'
          WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded' AND (i.owner_user_id IS NULL OR ws.user_id = i.owner_user_id)) THEN 'wrap-up'
        WHEN i.direction = 'outbound' AND i.outcome IN (${sql.join(UNANSWERED_OUTBOUND_OUTCOMES.map(o => sql`${o}`), sql`, `)}) THEN 'unanswered'
        WHEN i.direction = 'inbound' AND NOT ${agentTookSql} THEN 'missed'
        WHEN EXISTS (SELECT 1 FROM call_events e JOIN agent_sessions ws ON ws.id = e.payload->>'agentSessionId'
          WHERE e.interaction_id = i.id AND e.type = 'wrapup.skipped' AND (i.owner_user_id IS NULL OR ws.user_id = i.owner_user_id)) THEN 'no-wrap-up'
        WHEN i.closed_at <= clock_timestamp() - ${NO_WRAPUP_AFTER_MINUTES} * interval '1 minute' THEN 'no-wrap-up'
      END`;

export const recordingSettledSql = sql`(i.closed_at <= clock_timestamp() - ${RECORDING_WAIT_MINUTES} * interval '1 minute' OR NOT EXISTS (SELECT 1 FROM recordings r
          JOIN recording_segments s ON s.recording_id = r.id WHERE r.interaction_id = i.id AND s.import_state = 'pending'))`;
