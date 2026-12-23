import "server-only";
import { getDb } from "./db";

/**
 * Counts only, never an id, a title or a person, because this goes into an alert. Install-wide on purpose: a
 * bot that cannot get into Meet fails every org at once.
 */

export interface FleetRollupRow {
  platform: string;
  status: "done" | "failed";
  /** Null on done rows, and on failed rows from before failure codes. */
  code: string | null;
  /** Started in the last 24 hours. */
  day: number;
  /** Started in the last 7 days (`day` included). */
  week: number;
}

const HOUR_MS = 3_600_000;

/**
 * Calls only: an import never had a notetaker. `started_at` has one fixed format, so it compares as text.
 * Nothing without a database.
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
       and coalesce(data->>'source', '') not in ('import', 'tab')
     group by 1, 2, 3
     order by 1, 2, 3`;
  return rows.map((r) => ({ platform: r.platform, status: r.status, code: r.code, day: r.day, week: r.week }));
}
