import { sql } from "drizzle-orm";
import type { DatasetDef } from "../datasets";
import { PERSON_COLUMNS } from "./common";

/** Both go with their person when they are erased. */
export const surveysDataset: DatasetDef = {
  id: "surveys",
  name: "Surveys and reviews",
  about: "One row a survey answer, or a referral.",
  rowWords: "One row a person's answer to a survey round, or a referral a person made.",
  personLevel: true,
  manageOnly: false,
  from: sql`(
      SELECT 'answer'::text AS kind, sa.id, sa.answered_at AS at, sa.survey_id, sa.campaign_id, sa.contact_id, sa.score, sa.band, sa.latest, NULL::text AS program_id, NULL::text AS referral_state
        FROM survey_answers sa
      UNION ALL
      SELECT 'referral', r.id, r.created_at, NULL, NULL, r.referrer_id, NULL, NULL, NULL, r.program_id, r.state
        FROM referrals r
    ) x
    LEFT JOIN surveys sv ON sv.id = x.survey_id
    LEFT JOIN campaigns cm ON cm.id = x.campaign_id
    LEFT JOIN referral_programs rp ON rp.id = x.program_id
    LEFT JOIN contacts c ON c.id = x.contact_id AND c.archived_at IS NULL`,
  time: { at: sql`x.at` },
  dayLabel: "Day",
  key: sql`(x.kind || ':' || x.id)`,
  columns: [
    { id: "kind", label: "What", type: "text", expr: sql`x.kind`, group: true, values: ["answer", "referral"] },
    { id: "survey", label: "Survey", type: "text", expr: sql`sv.name`, key: sql`sv.id`, group: true },
    { id: "round", label: "Round", type: "text", expr: sql`cm.name`, key: sql`cm.id`, group: true },
    { id: "band", label: "Band", type: "text", expr: sql`x.band`, group: true, values: ["low", "middle", "high"] },
    { id: "score", label: "Score", type: "number", expr: sql`x.score`, group: true, aggs: ["avg", "min", "max"] },
    { id: "latest", label: "Their latest answer", type: "bool", expr: sql`x.latest` },
    { id: "programme", label: "Referral programme", type: "text", expr: sql`rp.name`, key: sql`rp.id`, group: true },
    { id: "referral_state", label: "Referral", type: "text", expr: sql`x.referral_state`, group: true, values: ["pending", "counted", "not_counted", "held"] },
    ...PERSON_COLUMNS,
  ],
  starts: { columns: ["day", "kind", "survey", "score", "email"], sort: "day" },
};
