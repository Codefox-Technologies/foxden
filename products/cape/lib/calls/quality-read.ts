import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { RATING_ISSUES, type RatingIssue } from "./rating";

export const QUALITY_MAX_DAYS = 90;

export type ProviderQuality = {
  driver: string;
  /** Rated calls in the window, their average score (null with none) and how many had each score, 1 to 5. */
  rated: number; averageScore: number | null; scores: [number, number, number, number, number];
  /** How many rated calls ticked each issue. */
  issues: Record<RatingIssue, number>;
  /** What the agents' browsers measured on the calls of the window (0097), the median of each call's last reading. */
  measured: { calls: number; jitterMs: number | null; roundTripMs: number | null; concealedPct: number | null;
    jitterBufferMs: number | null; playoutDelayMs: number | null };
};

/**
 * Anselm: how calls sounded, by phone provider, over the last `days` days: the agents' ratings (0103) beside
 * what their browsers measured (0097). A server runs one provider at a time, so the A/B test is days on one, then days
 * on the other, both read here side by side. A report filed before 0103 has no provider and is left out.
 */
export async function readCallQuality(q: DbOrTx, tenantId: string, days: number): Promise<{ days: number; providers: ProviderQuality[] }> {
  const since = sql`clock_timestamp() - make_interval(days => ${days})`;
  const ratings = await q.execute<{ driver: string; rated: number; avg: number | null; scores: number[]; issues: Record<string, number> | null }>(sql`
    SELECT driver, count(*)::int AS rated, round(avg(score)::numeric, 2)::float AS avg,
      ARRAY[count(*) FILTER (WHERE score = 1), count(*) FILTER (WHERE score = 2), count(*) FILTER (WHERE score = 3),
            count(*) FILTER (WHERE score = 4), count(*) FILTER (WHERE score = 5)]::int[] AS scores,
      (SELECT jsonb_object_agg(issue, n) FROM (SELECT issue, count(*)::int AS n FROM call_ratings r2, unnest(r2.issues) AS issue
         WHERE r2.tenant_id = ${tenantId} AND r2.driver = r.driver AND r2.created_at >= ${since} GROUP BY issue) x) AS issues
    FROM call_ratings r WHERE tenant_id = ${tenantId} AND created_at >= ${since} GROUP BY driver`);
  const median = (path: string) => sql.raw(`percentile_cont(0.5) WITHIN GROUP (ORDER BY (${path})::float)`);
  const measured = await q.execute<{ driver: string; calls: number; jitter: number | null; rtt: number | null; concealed: number | null;
    buffer: number | null; playout: number | null }>(sql`
    SELECT driver, count(*)::int AS calls, ${median("report->'received'->>'jitterMs'")} AS jitter, ${median("report->'network'->>'rttMs'")} AS rtt,
      ${median("report->'received'->>'concealedPct'")} AS concealed, ${median("report->'received'->>'jitterBufferMs'")} AS buffer,
      ${median("report->'playout'->>'delayMs'")} AS playout
    FROM (SELECT DISTINCT ON (interaction_id) driver, report FROM call_audio_reports
      WHERE tenant_id = ${tenantId} AND kind = 'call' AND driver IS NOT NULL AND created_at >= ${since}
      ORDER BY interaction_id, created_at DESC) last GROUP BY driver`);
  const round = (n: number | null) => n === null ? null : Math.round(n * 10) / 10;
  const drivers = [...new Set([...ratings.map(r => r.driver), ...measured.map(m => m.driver)])].sort();
  return { days, providers: drivers.map(driver => {
    const r = ratings.find(x => x.driver === driver), m = measured.find(x => x.driver === driver);
    const scores = (r?.scores ?? [0, 0, 0, 0, 0]).map(Number) as ProviderQuality["scores"];
    return { driver, rated: r?.rated ?? 0, averageScore: r?.avg ?? null, scores,
      issues: Object.fromEntries(RATING_ISSUES.map(issue => [issue, r?.issues?.[issue] ?? 0])) as Record<RatingIssue, number>,
      measured: { calls: m?.calls ?? 0, jitterMs: round(m?.jitter ?? null), roundTripMs: round(m?.rtt ?? null), concealedPct: round(m?.concealed ?? null),
        jitterBufferMs: round(m?.buffer ?? null), playoutDelayMs: round(m?.playout ?? null) } };
  }) };
}
