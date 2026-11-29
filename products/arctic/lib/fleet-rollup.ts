import "server-only";
import { getDb } from "./db";

/**
 * Finished meetings across the whole install, counted for the fleet check
 * (lib/fleet-alerts.ts, app/api/cron/fleet-check).
 *
 * Counts only: a bucket is a platform, a terminal status and a failure code,
 * never a meeting, so nothing read here can carry an id, a title or a person
 * into an alert. Install-wide on purpose: the operator watching the box is
 * the reader, and a bot that cannot get into Meet fails every org at once.
 */

/** One (platform, status, failure code) bucket of finished meetings. */
export interface FleetRollupRow {
  platform: string;
  status: "done" | "failed";
  /** Null on every done row, and on failed rows from before failure codes. */
  code: string | null;
  /** Meetings in this bucket that started in the last 24 hours. */
  day: number;
  /** Meetings in this bucket that started in the last 7 days (`day` included). */
  week: number;
}

const HOUR_MS = 3_600_000;

/**
 * Done and failed meetings that started in the 7 days before `now`, grouped.
 * Calls only: an imported recording never had a notetaker, so it is no part of
 * how the fleet is doing.
 * Windows are by `started_at` (the only time every row has), which is an ISO
 * string in one fixed format, so it compares as text. An install without a
 * database has no history to count and returns nothing.
 */
export async function fleetRollup(now: Date = new Date()): Promise<FleetRollupRow[]> {
  const db = getDb();
  if (!db) return [];
  const dayAgo = new Date(now.getTime() - 24 * HOUR_MS).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR_MS).toISOString();
  const rows = await db<{ platform: string; status: "done" | "failed"; code: string | null; day: number; week: number }[]>`
    select coalesce(data->>'platform', 'unknown') as platform,
           status,
           failure_code as code,
           count(*) filter (where started_at > ${dayAgo}) as day,
           count(*) as week
      from meetings
     where status in ('done', 'failed') and started_at > ${weekAgo}
       and coalesce(data->>'source', '') <> 'import'
     group by 1, 2, 3
     order by 1, 2, 3`;
  return rows.map((r) => ({ platform: r.platform, status: r.status, code: r.code, day: r.day, week: r.week }));
}
