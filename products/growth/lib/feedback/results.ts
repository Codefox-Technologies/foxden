import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { surveys } from "@/lib/db/schema";
import { figureOf, type Figure } from "./score";
import { carries } from "./uses";

/** "Asked" is a recipient the mail service took the email for and that did not bounce. */

type SurveyRow = typeof surveys.$inferSelect;

export const ASKED = sql`r.state IN ('sent', 'delivered', 'complained')`;

export interface Round {
  campaignId: string;
  name: string;
  wentAt: Date | null;
  asked: number;
  figure: Figure;
}

interface CountRow {
  n: number;
  high: number;
  middle: number;
  low: number;
  sum: number;
}
const counted = (r: CountRow | undefined) => ({ n: r?.n ?? 0, high: r?.high ?? 0, middle: r?.middle ?? 0, low: r?.low ?? 0, sum: r?.sum ?? 0 });

const BAND_COUNTS = sql`count(*)::int AS n,
  (count(*) FILTER (WHERE sa.band = 'high'))::int AS high,
  (count(*) FILTER (WHERE sa.band = 'middle'))::int AS middle,
  (count(*) FILTER (WHERE sa.band = 'low'))::int AS low,
  coalesce(sum(sa.score), 0)::int AS sum`;

async function roundsOf(dbx: DbOrTx, survey: SurveyRow, campaignId: string): Promise<Round[]> {
  const rows = (await dbx.execute(sql`
    SELECT cmp.id, cmp.name, cmp.started_at,
      (SELECT count(*)::int FROM campaign_recipients r WHERE r.campaign_id = cmp.id AND ${ASKED}) AS asked,
      a.n, a.high, a.middle, a.low, a.sum
    FROM campaigns cmp
    LEFT JOIN LATERAL (SELECT ${BAND_COUNTS} FROM survey_answers sa WHERE sa.survey_id = ${survey.id} AND sa.campaign_id = cmp.id AND sa.set_aside_at IS NULL) a ON TRUE
    WHERE cmp.frozen IS NOT NULL AND ${carries({ survey: survey.id }, { frozen: true })} AND cmp.id = ${campaignId}
    ORDER BY cmp.started_at ASC NULLS LAST, cmp.id ASC`)) as unknown as Array<CountRow & { id: string; name: string; started_at: Date | string | null; asked: number }>;
  return rows.map((r) => ({
    campaignId: r.id,
    name: r.name,
    wentAt: r.started_at ? new Date(r.started_at) : null,
    asked: r.asked,
    figure: figureOf(survey.kind, counted(r), survey.minAnswers),
  }));
}

/** One campaign's round of a survey: how many it asked and what they answered, or null when it did not ask it. */
export async function surveyRound(dbx: DbOrTx, survey: SurveyRow, campaignId: string): Promise<Round | null> {
  return (await roundsOf(dbx, survey, campaignId))[0] ?? null;
}
