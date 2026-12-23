import { sql, type SQL } from "drizzle-orm";

/**
 * A bare `day::date` compared with a timestamp is read at midnight in the session's time zone, so on a database not
 * on UTC rows fall outside the UTC days they are counted under.
 */
export const utcStart = (day: string, plus = 0): SQL => sql`((${day}::date + ${plus}::int)::timestamp AT TIME ZONE 'UTC')`;
