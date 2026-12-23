import { sql, type SQL } from "drizzle-orm";
import { weekStartDay } from "@/common/week-start";

/**
 * Postgres's weeks start on Monday, so a team week that starts later is shifted in by the days after
 * Monday and back out again.
 */
export function weekTrunc(local: SQL): SQL {
  const shift = (weekStartDay() + 6) % 7;
  return shift === 0
    ? sql`date_trunc('week', ${local})`
    : sql`(date_trunc('week', ${local} - make_interval(days => ${shift})) + make_interval(days => ${shift}))`;
}
