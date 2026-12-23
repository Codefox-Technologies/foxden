import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { ScoreModel } from "./model";

/**
 * How many people are in each threshold now, and how many are heating up (20 points or more in 7 days) or cooled
 * (left a threshold downwards in 7 days).
 */

const HEATING_POINTS = 20;
const HEATING_DAYS = 7;

export interface ScoreFigures {
  perThreshold: Record<string, number>;
  below: number;
  none: number;
  heatingUp: number;
  cooling: number;
}

export async function scoreFigures(dbx: DbOrTx, model: ScoreModel, now: Date = new Date()): Promise<ScoreFigures> {
  const week = new Date(now.getTime() - HEATING_DAYS * 86_400_000).toISOString();
  const [bands, people, heat, cool] = await Promise.all([
    dbx.execute<{ band: string | null; n: number }>(sql`
      SELECT s.band, count(*)::int AS n FROM contact_scores s JOIN contacts c ON c.id = s.contact_id AND c.archived_at IS NULL
      WHERE s.score_key = 'main' AND s.value <> 0 GROUP BY s.band`),
    dbx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM contacts WHERE archived_at IS NULL`),
    dbx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM (SELECT contact_id FROM point_awards WHERE at >= ${week}::timestamptz GROUP BY contact_id HAVING sum(points) >= ${HEATING_POINTS}) h`),
    dbx.execute<{ n: number }>(sql`SELECT count(DISTINCT contact_id)::int AS n FROM score_crossings WHERE direction = 'down' AND score_key = 'main' AND at >= ${week}::timestamptz`),
  ]);
  const perThreshold: Record<string, number> = Object.fromEntries(model.thresholds.map((t) => [t.id, 0]));
  let below = 0;
  for (const b of bands) {
    if (b.band && b.band in perThreshold) perThreshold[b.band] = b.n;
    else below += b.n;
  }
  const scored = [...bands].reduce((a, b) => a + b.n, 0);
  const none = Math.max(0, (people[0]?.n ?? 0) - scored);
  return { perThreshold, below, none, heatingUp: heat[0]?.n ?? 0, cooling: cool[0]?.n ?? 0 };
}
