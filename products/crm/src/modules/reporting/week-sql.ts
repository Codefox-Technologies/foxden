import { sql, type SQL } from "drizzle-orm";
import { weekStartDay } from "@/common/week-start";

/**
 * `date_trunc('week', …)` on the team's week (`business_week_start`, Corwin).
 * Postgres's weeks start on Monday, so a week that starts later is
 * shifted in by the days after Monday and back out again; a Monday week is
 * Postgres's own.
 */
export function weekTrunc(local: SQL): SQL {
  const shift = (weekStartDay() + 6) % 7;
  return shift === 0
    ? sql`date_trunc('week', ${local})`
    : sql`(date_trunc('week', ${local} - make_interval(days => ${shift})) + make_interval(days => ${shift}))`;
}
