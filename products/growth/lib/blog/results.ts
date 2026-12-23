import { and, eq, gte, inArray, sql, sum } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { getAnalyticsSettings } from "@/lib/analytics/settings";
import { BLOG_ESTIMATE_WORDS } from "@/lib/analytics/words";
import { blogCountryDays, blogVisitDays, blogVisits, formSignups, guideRequests, postSignups } from "@/lib/db/schema";
import { per100, windowStart, type ResultDays } from "@/lib/pages/results";
import { utcDay } from "@/lib/pages/visits";
import { BLOG_RESULTS_WORDS } from "./words";

/** Sign-ups are read from the sign-up records themselves. Days are UTC days, today included. */

export interface PostResults {
  days: ResultDays;
  views: number;
  guideRequests: number;
  signups: number;
  confirmed: number;
  /** Null with no views to divide by. */
  per100: number | null;
  /** Oldest first, with nothing missing. */
  byDay: Array<{ day: string; views: number; signups: number; guideRequests: number }>;
  sources: Array<{ source: string; views: number }>;
  /** Null while the blog counts views only. */
  visitors: { visitors: number; visits: number; bounces: number; visitSeconds: number } | null;
  /** Null while Settings says not to look countries up. */
  countries: Array<{ country: string; views: number; visitors: number }> | null;
  words: readonly string[];
}

const DAY = 86_400_000;

export async function postResults(dbx: DbOrTx, postId: string, days: ResultDays = 30, now = new Date()): Promise<PostResults> {
  const from = windowStart(days, now);
  const [viewDays, signupDays, requestDays, sources] = await Promise.all([
    dbx
      .select({ day: sql<string>`${blogVisits.day}::text`, views: sql<number>`sum(${blogVisits.views})::int` })
      .from(blogVisits)
      .where(and(eq(blogVisits.target, postId), gte(blogVisits.day, from.day)))
      .groupBy(blogVisits.day),
    dbx
      .select({
        day: sql<string>`(${formSignups.createdAt} AT TIME ZONE 'UTC')::date::text`,
        signups: sql<number>`count(*)::int`,
        confirmed: sql<number>`count(*) FILTER (WHERE ${formSignups.state} = 'confirmed')::int`,
      })
      .from(postSignups)
      .innerJoin(formSignups, eq(formSignups.id, postSignups.signupId))
      .where(and(eq(postSignups.postId, postId), gte(formSignups.createdAt, from.at)))
      .groupBy(sql`1`),
    dbx
      .select({ day: sql<string>`(${guideRequests.createdAt} AT TIME ZONE 'UTC')::date::text`, requests: sql<number>`count(*)::int` })
      .from(guideRequests)
      .where(and(sql`${guideRequests.via} @> ${JSON.stringify({ kind: "post", id: postId })}::jsonb`, gte(guideRequests.createdAt, from.at)))
      .groupBy(sql`1`),
    dbx
      .select({ source: blogVisits.source, views: sql<number>`sum(${blogVisits.views})::int` })
      .from(blogVisits)
      .where(and(eq(blogVisits.target, postId), gte(blogVisits.day, from.day)))
      .groupBy(blogVisits.source)
      .orderBy(sql`2 DESC`, blogVisits.source),
  ]);
  const viewsOn = new Map(viewDays.map((r) => [r.day, r.views]));
  const signupsOn = new Map(signupDays.map((r) => [r.day, r.signups]));
  const requestsOn = new Map(requestDays.map((r) => [r.day, r.requests]));
  const byDay = Array.from({ length: days }, (_, i) => {
    const day = utcDay(new Date(from.at.getTime() + i * DAY));
    return { day, views: viewsOn.get(day) ?? 0, signups: signupsOn.get(day) ?? 0, guideRequests: requestsOn.get(day) ?? 0 };
  });
  const views = byDay.reduce((n, d) => n + d.views, 0);
  const signups = signupDays.reduce((n, d) => n + d.signups, 0);
  const confirmed = signupDays.reduce((n, d) => n + d.confirmed, 0);
  const guideRequestCount = requestDays.reduce((n, d) => n + d.requests, 0);
  const counting = await getAnalyticsSettings(dbx);
  const estimate = !counting.blogViewsOnly;
  const countries = counting.blogNoCountries
    ? null
    : await dbx
        .select({ country: blogCountryDays.country, views: sql<number>`sum(${blogCountryDays.views})::int`, visitors: sql<number>`sum(${blogCountryDays.visitors})::int` })
        .from(blogCountryDays)
        .where(and(eq(blogCountryDays.target, postId), gte(blogCountryDays.day, from.day)))
        .groupBy(blogCountryDays.country)
        .orderBy(sql`3 DESC`, sql`2 DESC`, blogCountryDays.country);
  let visitors: PostResults["visitors"] = null;
  if (estimate) {
    const [v] = await dbx
      .select({ visitors: sql<number>`coalesce(sum(${blogVisitDays.visitors}), 0)::int`, visits: sql<number>`coalesce(sum(${blogVisitDays.visits}), 0)::int`, bounces: sql<number>`coalesce(sum(${blogVisitDays.bounces}), 0)::int`, visitSeconds: sql<number>`coalesce(sum(${blogVisitDays.visitSeconds}), 0)::float8` })
      .from(blogVisitDays)
      .where(and(eq(blogVisitDays.target, postId), gte(blogVisitDays.day, from.day)));
    visitors = v!;
  }
  return { days, views, guideRequests: guideRequestCount, signups, confirmed, per100: per100(guideRequestCount, views), byDay, sources, visitors, countries, words: estimate ? BLOG_ESTIMATE_WORDS : BLOG_RESULTS_WORDS };
}

export async function blogFigures(dbx: DbOrTx, days: ResultDays = 30, now = new Date()): Promise<{ days: ResultDays; views: number; guideRequests: number; signups: number }> {
  const from = windowStart(days, now);
  const [[v], [g], [s]] = await Promise.all([
    dbx.select({ views: sql<number>`coalesce(sum(${blogVisits.views}), 0)::int` }).from(blogVisits).where(gte(blogVisits.day, from.day)),
    dbx
      .select({ requests: sql<number>`count(*)::int` })
      .from(guideRequests)
      .where(and(sql`${guideRequests.via} @> ${JSON.stringify({ kind: "post" })}::jsonb`, gte(guideRequests.createdAt, from.at))),
    dbx.select({ signups: sql<number>`count(*)::int` }).from(postSignups).innerJoin(formSignups, eq(formSignups.id, postSignups.signupId)).where(gte(formSignups.createdAt, from.at)),
  ]);
  return { days, views: v?.views ?? 0, guideRequests: g?.requests ?? 0, signups: s?.signups ?? 0 };
}

export async function recentPostViews(dbx: DbOrTx, postIds: readonly string[], days: ResultDays = 7, now = new Date()): Promise<Map<string, number>> {
  const out = new Map<string, number>(postIds.map((id) => [id, 0]));
  if (postIds.length === 0) return out;
  const from = windowStart(days, now);
  const rows = await dbx
    .select({ target: blogVisits.target, views: sum(blogVisits.views).mapWith(Number) })
    .from(blogVisits)
    .where(and(inArray(blogVisits.target, [...postIds]), gte(blogVisits.day, from.day)))
    .groupBy(blogVisits.target);
  for (const r of rows) out.set(r.target, r.views);
  return out;
}
