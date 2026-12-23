import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { connectedCallSql } from "@/modules/leads/call-outcomes";
import { validAudit } from "@/modules/leads/progression-sql";
import { isTestDeal, isTestLead, touchesTestRecord } from "@/modules/test-records/service";
import { touchCountry } from "@/modules/data-model/geo";
import { inCountries, ownedBy, type Owners } from "./owners";
import { legacyDiscoverySql, stageSql } from "@/modules/leads/stage-sql";

/**
 * The one rule for which side a call, email or LinkedIn message worked, decided for the person at the time
 * of the touch, never from where they stand today. Pipeline: they were on an opportunity then (open, won
 * or lost), or a lead of theirs was at Discovery booked, Discovery sat or Converted, had a meeting booked
 * its stage had not caught up with, or was a no-show after a booking. Outreach: they had a lead and none
 * of that holds, Nurture and Disqualified included. Unattributed: nobody known, or no lead and no
 * opportunity yet; in the totals only. A test record is no side at all.
 */
export type TouchSide = "outreach" | "pipeline" | "unattributed";

/**
 * The stages flagged pipeline on the lead stage list. `discovery`, which old audit rows still name, goes
 * with the meeting-booked stage.
 */
const PIPELINE_STATUSES = sql`(SELECT side_ls.key FROM option_list_items side_ls WHERE side_ls.list = 'lead_stage' AND side_ls.pipeline
  UNION ALL SELECT ${legacyDiscoverySql} WHERE EXISTS (SELECT 1 FROM option_list_items side_ls WHERE side_ls.list = 'lead_stage'
    AND side_ls.role = 'meeting_booked' AND side_ls.pipeline))`;

/**
 * The last audited move at or before then, through `validAudit`, else New. A lead with no audited move
 * stands where it is now from the date that status carries, as `leadsInPeriod` dates it, and was New
 * before that.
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
 * The opportunity existed then, and they were its primary contact, attached to it, or had a lead converted
 * into it by then. Open, won or lost alike. Not a test opportunity.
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
 * Either id may be null. A person with two leads is the pipeline's when either is. A few correlated
 * subqueries per touch, fine at thousands of touches a month.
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

/** Every call query here reads its `calls` row as `c`. */
export const callSide = () => touchSide(sql`c.contact_id`, sql`c.deal_id`, sql`c.started_at`);

/**
 * `isConnectedCall`, the rule that moves a lead to Contacted. Every connected count, connect rate and talk
 * time must read this, never `c.connected`.
 */
export const connectedCall = () => sql.raw(connectedCallSql("c"));

/** Read as `c`: in [from, to), none about a test record. */
export function outboundCallsIn({ from, to, ownerId, country }: { from: Date; to: Date; ownerId?: Owners; country?: readonly string[] }): SQL {
  return sql`c.direction = 'outbound'
    AND c.started_at >= ${from.toISOString()}::timestamptz AND c.started_at < ${to.toISOString()}::timestamptz
    AND NOT ${touchesTestRecord(sql`c.contact_id`, sql`c.deal_id`)}
    AND ${ownedBy(sql`c.owner_id`, ownerId)}
    AND ${inCountries(() => touchCountry("c.contact_id", "c.external_number", "c.deal_id"), country)}`;
}

export interface OutboundCalls {
  /** Calls to a person on the outreach side when called. The calling targets count these. */
  made: number;
  connected: number;
  connectRate: number | null;
  /** On answered outreach calls: a no-answer's seconds are ringing or voicemail. */
  totalTalkSecs: number;
  /** Per answered outreach call. */
  avgTalkSecs: number;
  /** made + toPipeline + unattributed. */
  total: number;
  toPipeline: number;
  /** To nobody known, or to a person with no lead and no opportunity at the time. */
  unattributed: number;
}

/**
 * Everything but `total`, `toPipeline` and `unattributed` counts outreach calls only. Same window, owner
 * and test-record rules as `callActivity` with direction outbound, so `total` matches the Calls tab.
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

