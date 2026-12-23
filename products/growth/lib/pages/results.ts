import { and, eq, gte, inArray, sql, sum, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { getAnalyticsSettings } from "@/lib/analytics/settings";
import { PAGE_ESTIMATE_WORDS } from "@/lib/analytics/words";
import { pageCountryDays, pageVisitDays, pageVisits } from "@/lib/db/schema";
import { utcDay } from "./visits";
import { PAGE_RESULTS_WORDS } from "./words";

/** One read for the record page and `get_page_results`, so they cannot disagree. Days are UTC days, today included. */

export const RESULT_DAYS = [7, 30, 90] as const;
export type ResultDays = (typeof RESULT_DAYS)[number];
export const resultDays = (raw: unknown, fallback: ResultDays = 30): ResultDays => {
  const n = typeof raw === "string" ? Number(raw) : raw;
  return (RESULT_DAYS as readonly unknown[]).includes(n) ? (n as ResultDays) : fallback;
};

export interface PageResults {
  days: ResultDays;
  views: number;
  signups: number;
  confirmed: number;
  /** Sign-ups for every 100 views in the same days, to one decimal; null with no views to divide by. */
  per100: number | null;
  byDay: Array<{ day: string; views: number; signups: number }>;
  sources: Array<{ source: string; views: number }>;
  /** Null while Settings, Websites says count views only. */
  visitors: { visitors: number; visits: number; bounces: number; visitSeconds: number } | null;
  /** Null while Settings, Websites says not to look them up. */
  countries: Array<{ country: string; views: number; visitors: number }> | null;
  words: readonly string[];
}

const DAY = 86_400_000;
export function windowStart(days: number, now: Date): { day: string; at: Date } {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const at = new Date(midnight - (days - 1) * DAY);
  return { day: utcDay(at), at };
}

export const per100 = (signups: number, views: number): number | null => (views > 0 ? Math.round((signups / views) * 1000) / 10 : null);

/**
 * What its form block took (`page_signups`), and a guide's request made on it (a trap's never; one whose joined
 * sign-up the page already counts, once). A guide request is confirmed when its joined sign-up is, else once the
 * emailed link was opened. Every figure of a page's sign-ups reads this, so they agree.
 */
export const PAGE_SIGNUP_ROWS: SQL = sql`(
  SELECT ps.page_id, fs.created_at, fs.state = 'confirmed' AS confirmed
    FROM page_signups ps JOIN form_signups fs ON fs.id = ps.signup_id
  UNION ALL
  SELECT gr.via ->> 'id', gr.created_at, coalesce(js.state = 'confirmed', gr.downloads > 0)
    FROM guide_requests gr LEFT JOIN form_signups js ON js.id = gr.signup_id
   WHERE gr.via ->> 'kind' = 'page' AND gr.via ->> 'id' IS NOT NULL AND gr.state <> 'trap'
     AND NOT EXISTS (SELECT 1 FROM page_signups p2 WHERE p2.signup_id = gr.signup_id)
)`;

export async function pageResults(dbx: DbOrTx, pageId: string, days: ResultDays = 30, now = new Date()): Promise<PageResults> {
  const from = windowStart(days, now);
  const [viewDays, signupDays, sources] = await Promise.all([
    dbx
      .select({ day: sql<string>`${pageVisits.day}::text`, views: sql<number>`sum(${pageVisits.views})::int` })
      .from(pageVisits)
      .where(and(eq(pageVisits.pageId, pageId), gte(pageVisits.day, from.day)))
      .groupBy(pageVisits.day),
    dbx.execute<{ day: string; signups: number; confirmed: number }>(sql`
      SELECT (x.created_at AT TIME ZONE 'UTC')::date::text AS day, count(*)::int AS signups, count(*) FILTER (WHERE x.confirmed)::int AS confirmed
        FROM ${PAGE_SIGNUP_ROWS} x WHERE x.page_id = ${pageId} AND x.created_at >= ${from.at.toISOString()}::timestamptz GROUP BY 1`).then((rows) => [...rows]),
    dbx
      .select({ source: pageVisits.source, views: sql<number>`sum(${pageVisits.views})::int` })
      .from(pageVisits)
      .where(and(eq(pageVisits.pageId, pageId), gte(pageVisits.day, from.day)))
      .groupBy(pageVisits.source)
      .orderBy(sql`2 DESC`, pageVisits.source),
  ]);
  const viewsOn = new Map(viewDays.map((r) => [r.day, r.views]));
  const signupsOn = new Map(signupDays.map((r) => [r.day, r.signups]));
  const byDay = Array.from({ length: days }, (_, i) => {
    const day = utcDay(new Date(from.at.getTime() + i * DAY));
    return { day, views: viewsOn.get(day) ?? 0, signups: signupsOn.get(day) ?? 0 };
  });
  const views = byDay.reduce((n, d) => n + d.views, 0);
  const signups = signupDays.reduce((n, d) => n + d.signups, 0);
  const confirmed = signupDays.reduce((n, d) => n + d.confirmed, 0);
  const counting = await getAnalyticsSettings(dbx);
  const estimate = !counting.pagesViewsOnly;
  const countries = counting.pagesNoCountries
    ? null
    : await dbx
        .select({ country: pageCountryDays.country, views: sql<number>`sum(${pageCountryDays.views})::int`, visitors: sql<number>`sum(${pageCountryDays.visitors})::int` })
        .from(pageCountryDays)
        .where(and(eq(pageCountryDays.pageId, pageId), gte(pageCountryDays.day, from.day)))
        .groupBy(pageCountryDays.country)
        .orderBy(sql`3 DESC`, sql`2 DESC`, pageCountryDays.country);
  let visitors: PageResults["visitors"] = null;
  if (estimate) {
    const [v] = await dbx
      .select({ visitors: sql<number>`coalesce(sum(${pageVisitDays.visitors}), 0)::int`, visits: sql<number>`coalesce(sum(${pageVisitDays.visits}), 0)::int`, bounces: sql<number>`coalesce(sum(${pageVisitDays.bounces}), 0)::int`, visitSeconds: sql<number>`coalesce(sum(${pageVisitDays.visitSeconds}), 0)::float8` })
      .from(pageVisitDays)
      .where(and(eq(pageVisitDays.pageId, pageId), gte(pageVisitDays.day, from.day)));
    visitors = v!;
  }
  return { days, views, signups, confirmed, per100: per100(signups, views), byDay, sources, visitors, countries, words: estimate ? PAGE_ESTIMATE_WORDS : PAGE_RESULTS_WORDS };
}

export async function recentFigures(dbx: DbOrTx, pageIds: readonly string[], days: ResultDays = 7, now = new Date()): Promise<Map<string, { views: number; signups: number }>> {
  const out = new Map<string, { views: number; signups: number }>(pageIds.map((id) => [id, { views: 0, signups: 0 }]));
  if (pageIds.length === 0) return out;
  const from = windowStart(days, now);
  const [views, signups] = await Promise.all([
    dbx
      .select({ pageId: pageVisits.pageId, views: sum(pageVisits.views).mapWith(Number) })
      .from(pageVisits)
      .where(and(inArray(pageVisits.pageId, [...pageIds]), gte(pageVisits.day, from.day)))
      .groupBy(pageVisits.pageId),
    dbx
      .execute<{ pageId: string; signups: number }>(sql`
        SELECT x.page_id AS "pageId", count(*)::int AS signups FROM ${PAGE_SIGNUP_ROWS} x
         WHERE x.page_id IN ${[...pageIds]} AND x.created_at >= ${from.at.toISOString()}::timestamptz GROUP BY x.page_id`)
      .then((rows) => [...rows]),
  ]);
  for (const r of views) out.get(r.pageId)!.views = r.views;
  for (const r of signups) out.get(r.pageId)!.signups = r.signups;
  return out;
}
