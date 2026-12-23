/** The window of rows after a position, for a log behind drizzle. Plain SQL products use `activity-rows.ts` alone. */

import { asc, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { activityPosition } from "./activity-rows.ts";

export { activityAnswer, activityPosition, type ActivityRow } from "./activity-rows.ts";

/** The rows after `after` in (time, id) order: what to select beside each row, what to filter on and how to order. */
export function activityWindow(time: AnyPgColumn, id: AnyPgColumn, after: string | null, idType: "text" | "uuid" = "text"): { key: SQL<string>; where: SQL | undefined; orderBy: SQL[] } {
  const at = activityPosition(after);
  const cast = sql.raw(idType);
  return {
    key: sql<string>`to_char(${time} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    // `::text` first: postgres.js puts a timestamp parameter through a JS Date, which keeps milliseconds only, so the
    // position would fall behind its rows and re-read them.
    where: at ? sql`(${time}, ${id}) > (${at.at}::text::timestamptz, ${at.id}::${cast})` : undefined,
    orderBy: [asc(time), asc(id)],
  };
}
