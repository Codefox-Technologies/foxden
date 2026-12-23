import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { Housekeeping } from "@/lib/ops/housekeeping";

/** Activity goes with its source row anyway (the cascades); this is the limit for the sources kept longer. */

export const ACTIVITY_KEPT_MONTHS = 25;
export const OVERFLOW_KEPT_DAYS = 30;
const BATCH = 5_000;

async function sweepActivity(db: Db, now: Date): Promise<number> {
  let total = 0;
  for (;;) {
    const gone = await db.execute<{ id: number }>(sql`
      DELETE FROM contact_activity WHERE id IN (
        SELECT id FROM contact_activity WHERE at < ${now.toISOString()}::timestamptz - make_interval(months => ${ACTIVITY_KEPT_MONTHS}) ORDER BY at, id LIMIT ${BATCH})
      RETURNING id`);
    const n = [...gone].length;
    total += n;
    if (n < BATCH) return total;
  }
}

async function sweepOverflow(db: Db, now: Date): Promise<number> {
  const gone = await db.execute<{ day: string }>(sql`
    DELETE FROM activity_overflow WHERE day < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date - ${OVERFLOW_KEPT_DAYS}::int RETURNING day`);
  return [...gone].length;
}

async function sweepCrossings(db: Db, now: Date): Promise<number> {
  const gone = await db.execute<{ id: number }>(sql`DELETE FROM score_crossings WHERE at < ${now.toISOString()}::timestamptz - interval '90 days' RETURNING id`);
  return [...gone].length;
}

async function sweepPreviews(db: Db, now: Date): Promise<number> {
  const gone = await db.execute<{ fingerprint: string }>(sql`DELETE FROM score_previews WHERE made_at < ${now.toISOString()}::timestamptz - interval '1 day' RETURNING fingerprint`);
  return [...gone].length;
}

async function sweepGoneCompanies(db: Db, now: Date): Promise<number> {
  const gone = await db.execute<{ id: string }>(sql`DELETE FROM fennec_companies WHERE gone_at < ${now.toISOString()}::timestamptz - interval '30 days' RETURNING id`);
  return [...gone].length;
}

export const scoringHousekeeping: readonly Housekeeping[] = [
  { name: "activity older than 25 months", run: sweepActivity },
  { name: "counts of activity not kept, after 30 days", run: sweepOverflow },
  { name: "score crossings after 90 days", run: sweepCrossings },
  { name: "score previews after a day", run: sweepPreviews },
  { name: "companies Fennec no longer has, after 30 days", run: sweepGoneCompanies },
];
