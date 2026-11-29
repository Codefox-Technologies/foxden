import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { connectedCallSql } from "@/modules/leads/call-outcomes";
import { validAudit } from "@/modules/leads/progression-sql";
import { isTestDeal, isTestLead, touchesTestRecord } from "@/modules/test-records/service";
import { touchCountry } from "@/modules/data-model/geo";
import { inCountries, ownedBy, type Owners } from "./owners";
import { legacyDiscoverySql, stageSql } from "@/modules/leads/stage-sql";

/**
 * Which side of the business a call, an email or a logged LinkedIn message
 * worked: OUTREACH or the PIPELINE (Bastian and Anselm: "Stages New,
 * Rung & Contacted are Outreach (cold calls). Stages from Discovery booked
 * onwards are Pipeline", and "each call counts under whichever side the lead
 * sits on when the call is made"). Decided for the person touched at the time
 * of the touch, never from where they stand today, so a call that booked a
 * meeting stays outreach after the lead is booked.
 *
 *   - pipeline: the person was on an opportunity then, open, won or lost (its
 *     primary contact, attached to it, converted into it, or the touch is
 *     filed on it), or one of their leads was at Discovery booked, Discovery
 *     sat or Converted, or had a meeting booked that its stage had not caught
 *     up with yet, or was a no-show after a booking.
 *   - outreach: the person had a lead then and none of that holds: New, Rung
 *     (outreach_attempted) or Contacted. Nurture and Disqualified count here
 *     too: calling somebody parked or turned down is re-engaging a person who
 *     is not in the pipeline.
 *   - unattributed: nobody known (an unmatched number), or a person with no
 *     lead and no opportunity yet. In the totals only.
 *
 * Calls, emails and LinkedIn all ask this one function, so the Overview,
 * Reports, the calling targets and the MCP tools cannot disagree on a side.
 * A test opportunity or lead is no side at all.
 */
export type TouchSide = "outreach" | "pipeline" | "unattributed";

/**
 * Lead statuses on the pipeline side: the stages flagged pipeline on the lead
 * stage list (PROC-04, migration 0144; "Pipeline starts here" on a stage's
 * menu). `discovery`, the one Discovery status before migration 0092 split it,
 * which old audit rows still name, goes with the meeting-booked stage.
 */
const PIPELINE_STATUSES = sql`(SELECT side_ls.key FROM option_list_items side_ls WHERE side_ls.list = 'lead_stage' AND side_ls.pipeline
  UNION ALL SELECT ${legacyDiscoverySql} WHERE EXISTS (SELECT 1 FROM option_list_items side_ls WHERE side_ls.list = 'lead_stage'
    AND side_ls.role = 'meeting_booked' AND side_ls.pipeline))`;

/**
 * A lead's status at `at`, read from its own history as `leadsInPeriod` reads
 * it: the last audited move at or before then, through `validAudit` (a move
 * later marked a mistake, and a slip undone within a minute, are no move; nor
 * is the correction itself), else New, which every lead is created at. A lead
 * with no audited move at all (written before the audit trail, or straight
 * into the table) stands where it is now from the date that status carries,
 * as `leadsInPeriod` dates it, and was New before that.
 */
function leadStatusAt(lead: string, at: SQLWrapper): SQL {
  const l = sql.raw(lead);
  const move = sql`side_m.entity_type = 'lead' AND side_m.entity_id = ${l}.id
    AND side_m.action IN ('lead.stage_changed', 'lead.converted', 'lead.disqualified') AND side_m.after ? 'status'
    AND side_m.after->>'earlierMoveMistake' IS DISTINCT FROM 'true' AND ${validAudit("side_m")}`;
  return sql`COALESCE(
    (SELECT side_m.after->>'status' FROM audit_events side_m WHERE ${move} AND side_m.created_at <= ${at}
      ORDER BY side_m.created_at DESC, side_m.id DESC LIMIT 1),
    CASE WHEN NOT EXISTS (SELECT 1 FROM audit_events side_m WHERE ${move})
      AND COALESCE(CASE ${l}.status WHEN ${stageSql("converted")} THEN ${l}.qualified_at WHEN ${stageSql("disqualified")} THEN ${l}.disqualified_at
        WHEN ${stageSql("meeting_held")} THEN ${l}.discovery_completed_at END, ${l}.created_at) <= ${at}
      THEN ${l}.status::text END,
    ${stageSql("start")})`;
}

/**
 * The person (or, with nobody matched, the opportunity the touch is filed on)
 * was on an opportunity at `at`: it existed then, and they were its primary
 * contact, had been attached to it, or had a lead converted into it by then.
 * Open, won or lost alike: a lost opportunity's people are still the
 * pipeline's (Bastian). Not a test opportunity.
 */
function onOpportunity(contactId: SQLWrapper, dealId: SQLWrapper, at: SQLWrapper): SQL {
  return sql`EXISTS (
    SELECT 1 FROM deals pipe_d
    WHERE (pipe_d.id = ${dealId} OR pipe_d.contact_id = ${contactId}
        OR EXISTS (SELECT 1 FROM deal_contacts pipe_dc WHERE pipe_dc.deal_id = pipe_d.id
          AND pipe_dc.contact_id = ${contactId} AND pipe_dc.created_at <= ${at})
        OR EXISTS (SELECT 1 FROM leads pipe_l WHERE pipe_l.qualified_deal_id = pipe_d.id
          AND pipe_l.contact_id = ${contactId} AND coalesce(pipe_l.qualified_at, pipe_d.created_at) <= ${at}))
      AND pipe_d.created_at <= ${at}
      AND NOT ${isTestDeal(sql`pipe_d.id`)}
  )`;
}

/**
 * The side ({@link TouchSide}) of a touch on `contactId` (and filed on
 * `dealId`, either may be null) at `at`, as 'outreach', 'pipeline' or
 * 'unattributed'. A person with two leads is the pipeline's when either is.
 *
 * ponytail: a few correlated subqueries per touch, fine at thousands of
 * touches a month; a materialised stage history would be the next step.
 */
export function touchSide(contactId: SQLWrapper, dealId: SQLWrapper, at: SQLWrapper): SQL {
  const theirs = sql`side_l.contact_id = ${contactId} AND side_l.created_at <= ${at} AND NOT ${isTestLead(sql`side_l.id`)}`;
  return sql`CASE
    WHEN ${onOpportunity(contactId, dealId, at)} THEN 'pipeline'
    -- OFFSET 0 here and wherever a side is read: without it Postgres copies the
    -- subquery into each test that reads it and plans and runs every copy. A
    -- week's call count took 60 ms to plan and 50 to run, now 10 and 10. Same rows.
    WHEN EXISTS (
      SELECT 1 FROM leads side_l CROSS JOIN LATERAL (SELECT ${leadStatusAt("side_l", at)} AS status OFFSET 0) side_s
      WHERE ${theirs} AND (side_s.status IN ${PIPELINE_STATUSES}
        -- Booked before its stage said so (a calendar booking moved days later), or a no-show moved back to work again.
        OR (side_s.status IN (${stageSql("start")}, ${stageSql("attempted")}, ${stageSql("reached")}) AND EXISTS (
          SELECT 1 FROM discovery_meetings side_dm WHERE side_dm.lead_id = side_l.id AND side_dm.booked_at <= ${at}
            AND side_dm.outcome <> 'cancelled'))
        -- Parked after a no-show: the Leads card's no-show, still the pipeline's.
        OR (side_s.status = ${stageSql("parked")} AND (
          SELECT side_dm.outcome FROM discovery_meetings side_dm WHERE side_dm.lead_id = side_l.id AND side_dm.scheduled_at <= ${at}
          ORDER BY side_dm.scheduled_at DESC, side_dm.booked_at DESC, side_dm.id DESC LIMIT 1) = 'no_show'))
    ) THEN 'pipeline'
    WHEN EXISTS (SELECT 1 FROM leads side_l WHERE ${theirs}) THEN 'outreach'
    ELSE 'unattributed' END`;
}

/** {@link touchSide} for a `calls` row read as `c`, which every call query here uses. */
export const callSide = () => touchSide(sql`c.contact_id`, sql`c.deal_id`, sql`c.started_at`);

/**
 * A conversation, for a `calls` row read as `c`: `isConnectedCall`, the rule
 * that moves a lead to Contacted (`connectedCallSql`). Every connected count,
 * connect rate and talk time reads this, never `c.connected`.
 */
export const connectedCall = () => sql.raw(connectedCallSql("c"));

/**
 * The outbound calls a period counts, read as `c`: in [from, to), none about a
 * test record, the rep's when one is named, in the countries when some are.
 */
export function outboundCallsIn({ from, to, ownerId, country }: { from: Date; to: Date; ownerId?: Owners; country?: readonly string[] }): SQL {
  return sql`c.direction = 'outbound'
    AND c.started_at >= ${from.toISOString()}::timestamptz AND c.started_at < ${to.toISOString()}::timestamptz
    AND NOT ${touchesTestRecord(sql`c.contact_id`, sql`c.deal_id`)}
    AND ${ownedBy(sql`c.owner_id`, ownerId)}
    AND ${inCountries(() => touchCountry("c.contact_id", "c.external_number", "c.deal_id"), country)}`;
}

export interface OutboundCalls {
  /** Outreach dials: calls to a person on the outreach side when called. The calling targets count these. */
  made: number;
  /** Of those, answered, and their share. */
  connected: number;
  connectRate: number | null;
  /** Talk on answered outreach calls: a no-answer's seconds are ringing or voicemail. */
  totalTalkSecs: number;
  /** Per answered outreach call, as the Calls tab averages. */
  avgTalkSecs: number;
  /** Every outbound call, the number the Calls tab's log reports: made + toPipeline + unattributed. */
  total: number;
  toPipeline: number;
  /** To nobody known, or to a person with no lead and no opportunity at the time. */
  unattributed: number;
}

/**
 * Outbound calls over [from, to), for the team or one rep, split by
 * {@link touchSide}. Everything but `total`, `toPipeline` and `unattributed`
 * measures outreach, so it counts outreach calls only. Same window, owner and
 * test-record rules as `callActivity` with direction outbound, so `total` is
 * the Calls tab's figure for the same window.
 */
export async function outboundCalls(
  db: DbOrTx,
  { from, to, ownerId, country }: { from: Date; to: Date; ownerId?: Owners; country?: readonly string[] },
): Promise<OutboundCalls> {
  const [row = {}] = await db.execute<Record<string, unknown>>(sql`
    SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE s.side = 'pipeline')::int AS to_pipeline,
      COUNT(*) FILTER (WHERE s.side = 'unattributed')::int AS unattributed,
      COUNT(*) FILTER (WHERE s.side = 'outreach' AND ${connectedCall()})::int AS connected,
      COALESCE(SUM(c.talk_time_sec) FILTER (WHERE s.side = 'outreach' AND ${connectedCall()}), 0)::int AS talk_secs
    FROM calls c CROSS JOIN LATERAL (SELECT ${callSide()} AS side OFFSET 0) s
    WHERE ${outboundCallsIn({ from, to, ownerId, country })}`);
  const total = Number(row.total ?? 0), toPipeline = Number(row.to_pipeline ?? 0), unattributed = Number(row.unattributed ?? 0);
  const made = total - toPipeline - unattributed, connected = Number(row.connected ?? 0), talk = Number(row.talk_secs ?? 0);
  return {
    made, connected, connectRate: made ? connected / made : null,
    totalTalkSecs: talk, avgTalkSecs: connected ? Math.round(talk / connected) : 0,
    total, toPipeline, unattributed,
  };
}

