import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { getRevenueSettings } from "./rules";

async function sweepVisits(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  // Kept until deleted: nothing to sweep.
  if (visitsKeepMonths === null) return 0;
  const before = sql`${now.toISOString()}::timestamptz - make_interval(months => ${visitsKeepMonths})`;
  const visits = await db.execute<{ id: number }>(sql`DELETE FROM site_visits WHERE last_at < ${before} RETURNING id`);
  const visitors = await db.execute<{ id: string }>(sql`DELETE FROM site_visitors WHERE contact_id IS NULL AND last_seen_at < ${before} RETURNING id`);
  return [...visits].length + [...visitors].length;
}

/**
 * A visit's touches go after the visits' period; an email click's, a sign-up's and a referral's after the period for
 * email events (`email_events_keep_months`). The deals they were credited to are queued to be credited again (0266's
 * trigger).
 */
async function sweepTouches(db: Db, now: Date): Promise<number> {
  const { visitsKeepMonths } = await getRevenueSettings(db);
  const at = sql`${now.toISOString()}::timestamptz`;
  // A period that is null (kept until deleted) makes its comparison null, so those touches stay.
  const done = await db.execute<{ id: number }>(sql`
    DELETE FROM touches
    WHERE (kind = 'visit' AND at < ${at} - make_interval(months => ${visitsKeepMonths}))
       OR (kind IN ('email_click', 'signup', 'referral', 'booking') AND at < ${at} - make_interval(months => (SELECT email_events_keep_months FROM instance_settings LIMIT 1)))
    RETURNING id`);
  return [...done].length;
}

/** An ad click id kept to measure ads (once conversions are connected) is kept 90 days, then only its kind stays. */
async function sweepClickIds(db: Db, now: Date): Promise<number> {
  const done = await db.execute<{ id: number }>(sql`UPDATE site_visits SET click_id = NULL WHERE click_id IS NOT NULL AND started_at < ${now.toISOString()}::timestamptz - interval '90 days' RETURNING id`);
  return [...done].length;
}

/** A sign-up never confirmed keeps no remembered browser. */
async function sweepSignupJoins(db: Db): Promise<number> {
  const done = await db.execute<{ id: string }>(sql`
    DELETE FROM signup_joins j USING form_signups s WHERE s.id = j.signup_id AND s.state = 'expired' RETURNING j.signup_id AS id`);
  return [...done].length;
}

async function sweepHandles(db: Db, now: Date): Promise<number> {
  const done = await db.execute<{ handle: string }>(sql`DELETE FROM email_join_handles WHERE made_at < ${now.toISOString()}::timestamptz - interval '1 day' RETURNING handle`);
  return [...done].length;
}

export const revenueHousekeeping: readonly Housekeeping[] = [
  { name: "remembered visits past their keeping period", run: sweepVisits },
  { name: "touches past their keeping period", run: sweepTouches },
  { name: "visits' ad click ids past 90 days", run: sweepClickIds },
  { name: "email join handles past a day", run: sweepHandles },
  { name: "remembered browsers of sign-ups that ran out", run: sweepSignupJoins },
];
