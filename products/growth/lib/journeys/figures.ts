import { sql, type SQL } from "drizzle-orm";

/**
 * The one way each of a journey's figures is counted. Entered: a pass that was ever in the journey (`active_at`),
 * never one only held, nor one passed over at the start. The goal is counted over those who entered at least its days
 * ago. The day's limit counts who entered directly today, not a cohort nor people a person let in.
 */

export const ENTERED: SQL = sql`active_at IS NOT NULL`;
export const LEFT: SQL = sql`(state = 'left' AND active_at IS NOT NULL)`;
export const LEFT_OUT: SQL = sql`(state = 'left' AND exit_reason = 'left_out')`;

export const enteredSince = (since: string): SQL => sql`(active_at IS NOT NULL AND entered_at >= ${since})`;

export function goalCounts(withinDays: number, now: Date): { reached: SQL; of: SQL } {
  const before = new Date(now.getTime() - withinDays * 86_400_000).toISOString();
  return {
    reached: sql`count(*) FILTER (WHERE active_at IS NOT NULL AND entered_at <= ${before} AND goal_met_at IS NOT NULL)::int`,
    of: sql`count(*) FILTER (WHERE active_at IS NOT NULL AND entered_at <= ${before})::int`,
  };
}

export const againstTheLimit = (dayStart: string): SQL => sql`(active_at IS NOT NULL AND entered_at >= ${dayStart}::timestamptz AND NOT cohort AND let_in_by IS NULL)`;
