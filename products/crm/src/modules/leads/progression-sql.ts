import { sql, type SQLWrapper } from "drizzle-orm";

import { isTestDeal } from "@/modules/test-records/service";
import { NO_SHOW_STEP, REACHED_DEAL_STEPS } from "./progression-stages";
import { STAGE_KEY } from "./stage-roles";
import { stageSql } from "./stage-sql";
export { reachedStep, type LeadProgressStage } from "./progression-stages";

/**
 * The progress step an opportunity stage stands for: its role (Anselm),
 * won and lost by its flags, and qualified as the converted lead stage. Since
 * the step is the role's own name; the names before, which
 * were Codefox's stages, are aliases (`REACHED_ALIASES`).
 */
const stageKey = (alias: string) => sql.raw(`CASE WHEN ${alias}.is_won THEN 'won' WHEN ${alias}.is_lost THEN 'lost'
  WHEN ${alias}.role = 'qualified' THEN '${STAGE_KEY.converted}' ELSE ${alias}.role END`);

/**
 * Corrections explicitly identifying a mistaken move remove that evidence. Rework does not.
 * Nor does a slip: a move undone within a minute (straight back to where it was), and its
 * undo, are a misclick, not two moves (audit: deals bounced into Proposal for 3 to
 * 23 seconds, a lead clicked through four stages in 5).
 */
export const validAudit = (alias: string) => sql.raw(`NOT EXISTS (
  SELECT 1 FROM audit_events correction WHERE correction.entity_type=${alias}.entity_type
    AND correction.entity_id=${alias}.entity_id AND correction.after->>'earlierMoveMistake'='true'
    AND (coalesce(correction.after->'undoes','[]'::jsonb) ? ${alias}.id
      OR coalesce(correction.after->'undoesMovesBack','[]'::jsonb) ? ${alias}.id))
  AND NOT EXISTS (
  SELECT 1 FROM audit_events slip WHERE slip.entity_type=${alias}.entity_type AND slip.entity_id=${alias}.entity_id
    AND slip.action=${alias}.action AND slip.id<>${alias}.id
    AND slip.created_at BETWEEN ${alias}.created_at - interval '60 seconds' AND ${alias}.created_at + interval '60 seconds'
    AND coalesce(${alias}.before->>'status', ${alias}.before->>'stageId') IS NOT NULL
    AND slip.before->>'status' IS NOT DISTINCT FROM ${alias}.after->>'status' AND slip.after->>'status' IS NOT DISTINCT FROM ${alias}.before->>'status'
    AND slip.before->>'stageId' IS NOT DISTINCT FROM ${alias}.after->>'stageId' AND slip.after->>'stageId' IS NOT DISTINCT FROM ${alias}.before->>'stageId')`);

/**
 * A set per lead, never a current-status histogram. Optional deal stages are
 * not inferred. Its steps are the instance's lead stages (an admin's own
 * included, N5), the opportunity roles and no_show.
 */
export function leadReachedStagesSql(id: SQLWrapper) {
  return sql<string[]>`(
    WITH deal_refs AS (
      -- Opportunities that still exist and are not tests: one deleted since, or
      -- a test, lends the lead neither Converted nor its stages (13 Oct audit).
      SELECT ref.id FROM (
        SELECT progression_lead.qualified_deal_id AS id FROM leads progression_lead WHERE progression_lead.id=${id} AND progression_lead.qualified_deal_id IS NOT NULL
        UNION SELECT after->>'dealId' FROM audit_events WHERE entity_type='lead' AND entity_id=${id} AND action='lead.converted'
      ) ref JOIN deals ref_deal ON ref_deal.id = ref.id WHERE NOT ${isTestDeal(sql`ref_deal.id`)}
    ),
    observed AS (
      SELECT ${stageSql("start")} AS step
      UNION SELECT progression_lead.status::text FROM leads progression_lead WHERE progression_lead.id=${id}
      UNION SELECT a.after->>'status' FROM audit_events a WHERE a.entity_type='lead' AND a.entity_id=${id}
        AND a.action IN ('lead.stage_changed','lead.converted','lead.disqualified') AND ${validAudit("a")}
      UNION SELECT a.before->>'status' FROM audit_events a WHERE a.entity_type='lead' AND a.entity_id=${id}
        AND a.action IN ('lead.stage_changed','lead.converted','lead.disqualified') AND ${validAudit("a")}
        AND a.after->>'earlierMoveMistake' IS DISTINCT FROM 'true'
      -- Negotiation is read off the stage's role alone, as before 26 Oct: its milestone is that same move's.
      UNION SELECT CASE m.step WHEN 'discovery_sat' THEN ${stageSql("meeting_held")} WHEN 'opportunity' THEN ${stageSql("converted")}
        WHEN 'negotiation' THEN NULL ELSE m.step END
      FROM pipeline_milestones m WHERE m.voided_at IS NULL AND (m.lead_id=${id} OR m.deal_id IN (SELECT id FROM deal_refs))
        AND (m.proof <> 'filled_in' OR m.step IN ('outreach_attempted','contacted','discovery_booked'))
      UNION SELECT ${stageSql("meeting_booked")} FROM discovery_meetings WHERE lead_id=${id}
      UNION SELECT ${stageSql("meeting_held")} FROM discovery_meetings WHERE lead_id=${id} AND outcome='sat'
      UNION SELECT 'no_show' FROM discovery_meetings WHERE lead_id=${id} AND outcome='no_show'
      UNION SELECT ${stageKey("s")} FROM deals d JOIN pipeline_stages s ON s.id=d.stage_id WHERE d.id IN (SELECT id FROM deal_refs)
      UNION SELECT ${stageKey("s")} FROM audit_events a JOIN pipeline_stages s ON s.id=a.after->>'stageId'
        WHERE a.entity_type='deal' AND a.entity_id IN (SELECT id FROM deal_refs) AND a.action IN ('deal.stage_changed','deal.created') AND ${validAudit("a")}
      UNION SELECT ${stageKey("s")} FROM audit_events a JOIN pipeline_stages s ON s.id=a.before->>'stageId'
        WHERE a.entity_type='deal' AND a.entity_id IN (SELECT id FROM deal_refs) AND a.action='deal.stage_changed' AND ${validAudit("a")}
          AND a.after->>'earlierMoveMistake' IS DISTINCT FROM 'true'
    ), reached AS (
      SELECT step FROM observed WHERE step <> ${stageSql("converted")} OR EXISTS (SELECT 1 FROM deal_refs)
      UNION SELECT ${stageSql("meeting_booked")} FROM observed WHERE step=${stageSql("meeting_held")}
      UNION SELECT ${stageSql("reached")} FROM observed WHERE step IN (${stageSql("meeting_booked")},${stageSql("meeting_held")})
      UNION SELECT ${stageSql("attempted")} FROM observed WHERE step IN (${stageSql("reached")},${stageSql("meeting_booked")},${stageSql("meeting_held")})
    )
    SELECT coalesce(array_agg(DISTINCT step ORDER BY step) FILTER(WHERE step IN (SELECT key FROM option_list_items WHERE list = 'lead_stage')
      OR step IN (${sql.join([...REACHED_DEAL_STEPS, NO_SHOW_STEP].map(step=>sql`${step}`),sql`, `)})), '{}') FROM reached
  )`;
}
