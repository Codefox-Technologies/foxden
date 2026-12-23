import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { rebuildYesterday } from "./rollup-rebuild";
import { deleteOldDayVisits } from "./surface-visits";
import { deleteOldSalts } from "./visitor-code";

/** Counts name nobody and stay as long as their site. */

/** Rows, cells and days all go by their day before it, so no cell counts a row that is already gone. */
const keptFrom = (now: Date, months: number) => sql`((${now.toISOString()}::timestamptz - make_interval(months => ${months})) AT TIME ZONE 'UTC')::date`;

async function sweepVisitRows(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  if (visitsKeepMonths === null) return 0;
  const done = await db.execute<{ id: number }>(sql`DELETE FROM site_visit_rows WHERE day < ${keptFrom(now, visitsKeepMonths)} RETURNING id`);
  return [...done].length;
}

async function sweepVisitCells(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  if (visitsKeepMonths === null) return 0;
  const done = await db.execute<{ n: number }>(sql`DELETE FROM site_visit_cells WHERE day < ${keptFrom(now, visitsKeepMonths)} RETURNING 1 AS n`);
  const days = await db.execute<{ n: number }>(sql`DELETE FROM site_visit_days WHERE day < ${keptFrom(now, visitsKeepMonths)} RETURNING 1 AS n`);
  return [...done].length + [...days].length;
}

async function sweepTrackedEvents(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  if (visitsKeepMonths === null) return 0;
  const done = await db.execute<{ id: number }>(sql`
    DELETE FROM tracked_events WHERE at < ${now.toISOString()}::timestamptz - make_interval(months => ${visitsKeepMonths}) RETURNING id`);
  return [...done].length;
}

/** They are read from the visits, so they go as the visits do. */
async function sweepPathWindows(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  if (visitsKeepMonths === null) return 0;
  const cut = keptFrom(now, visitsKeepMonths);
  const days = await db.execute<{ day: string }>(sql`DELETE FROM path_days WHERE day < ${cut} RETURNING day`);
  const months = await db.execute<{ month: string }>(sql`DELETE FROM path_months WHERE month < date_trunc('month', ${cut})::date RETURNING month`);
  return [...days].length + [...months].length;
}

async function sweepCohorts(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  if (visitsKeepMonths === null) return 0;
  const done = await db.execute<{ n: number }>(sql`
    DELETE FROM retention_cohorts WHERE cohort_start < ${keptFrom(now, visitsKeepMonths)} RETURNING 1 AS n`);
  return [...done].length;
}

async function sweepFunnelEntries(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  if (visitsKeepMonths === null) return 0;
  const done = await db.execute<{ n: number }>(sql`
    DELETE FROM funnel_entries WHERE entered_at < ${now.toISOString()}::timestamptz - make_interval(months => ${visitsKeepMonths}) RETURNING 1 AS n`);
  return [...done].length;
}

async function sweepArchived(db: Db, now: Date): Promise<number> {
  const at = now.toISOString();
  const gone = await db.execute<{ id: string }>(sql`DELETE FROM goals WHERE archived_at < ${at}::timestamptz - interval '25 months' RETURNING id`);
  const funnelsGone = await db.execute<{ id: string }>(sql`DELETE FROM funnels WHERE archived_at < ${at}::timestamptz - interval '25 months' RETURNING id`);
  return [...gone].length + [...funnelsGone].length;
}

async function sweepShares(db: Db, now: Date): Promise<number> {
  const done = await db.execute<{ id: string }>(sql`
    DELETE FROM results_shares
    WHERE (state = 'revoked' AND revoked_at < ${now.toISOString()}::timestamptz - interval '90 days')
       OR (state = 'ended' AND ends_at < ${now.toISOString()}::timestamptz - interval '90 days')
    RETURNING id`);
  return [...done].length;
}

async function sweepReports(db: Db, now: Date): Promise<number> {
  const at = now.toISOString();
  const mails = await db.execute<{ id: string }>(sql`DELETE FROM results_reports WHERE state = 'archived' AND archived_at < ${at}::timestamptz - interval '25 months' RETURNING id`);
  const sends = await db.execute<{ id: string }>(sql`DELETE FROM results_report_sends WHERE at < ${at}::timestamptz - interval '25 months' RETURNING report_id AS id`);
  return [...mails].length + [...sends].length;
}

export const analyticsHousekeeping: readonly Housekeeping[] = [
  // The collector deletes yesterday's salt at the day's first count; these are for a day nothing was counted on.
  { name: "the day's salt after its day", run: (db, now) => deleteOldSalts(db, now) },
  { name: "the pages' and the blog's open visits after their day", run: (db, now) => deleteOldDayVisits(db, now) },
  { name: "the visits' cells worked out again for yesterday", run: rebuildYesterday },
  { name: "visit rows past their keeping period", run: sweepVisitRows },
  { name: "the visits' per-day cells and days past the visits' keeping period", run: sweepVisitCells },
  { name: "remembered browsers' actions past their keeping period", run: sweepTrackedEvents },
  { name: "paths' windows past the visits' keeping period", run: sweepPathWindows },
  { name: "retention's cohorts past the visits' keeping period", run: sweepCohorts },
  { name: "funnel entries past the visits' keeping period", run: sweepFunnelEntries },
  { name: "goals and funnels 25 months after they were archived", run: sweepArchived },
  { name: "shared links 90 days after they were revoked or ended", run: sweepShares },
  { name: "Results mails 25 months after they were archived, and sends past 25 months", run: sweepReports },
];
