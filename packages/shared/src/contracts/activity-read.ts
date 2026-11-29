/**
 * The product's half of `contracts/activity.ts`, for a log kept in Postgres behind drizzle: the window of rows after
 * a position. The position, the answer and the row they are built from are `activity-rows.ts`'s (no query builder
 * there, so a product on plain SQL shares them); they are re-exported here so a drizzle product imports one module.
 */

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
    // `::text` first: postgres.js serialises a parameter the server describes as a timestamp through a JS Date,
    // which keeps milliseconds only, so the position would fall behind the rows it was taken after and re-read them.
    where: at ? sql`(${time}, ${id}) > (${at.at}::text::timestamptz, ${at.id}::${cast})` : undefined,
    orderBy: [asc(time), asc(id)],
  };
}
