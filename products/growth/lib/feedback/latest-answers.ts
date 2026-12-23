import { sql } from "drizzle-orm";

/**
 * One row per survey and contact, never an answer set aside. An anonymous website answer is nobody's; a choice, an
 * open question and an answer kept before bands were kept have no band. On a tie of times an email's newest wins.
 */
export const LATEST_ANSWERS = sql`(
  SELECT DISTINCT ON (a.survey_id, a.contact_id) a.survey_id, a.contact_id, a.score, a.band, a.answered_at
  FROM (
    SELECT survey_id, contact_id, score, band, answered_at, latest::int AS lead FROM survey_answers WHERE set_aside_at IS NULL
    UNION ALL
    SELECT survey_id, contact_id, score, band, answered_at, 0 FROM survey_web_answers WHERE contact_id IS NOT NULL AND set_aside_at IS NULL AND score IS NOT NULL
    UNION ALL
    SELECT survey_id, contact_id, score, band, submitted_at, 0 FROM pampas_survey_answers WHERE contact_id IS NOT NULL AND set_aside_at IS NULL AND band IS NOT NULL
  ) a
  ORDER BY a.survey_id, a.contact_id, a.answered_at DESC, a.lead DESC
)`;
