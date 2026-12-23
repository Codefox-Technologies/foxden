import { sql, type SQLWrapper } from "drizzle-orm";
import { stageSql } from "./stage-sql";

/** The dashboard and its drill-through list must use exactly the same buckets. */
export function leadInventoryStageSql(id: SQLWrapper, status: SQLWrapper) {
  return sql`CASE WHEN ${status} IN (${stageSql("meeting_booked")}, ${stageSql("parked")}) AND (
    SELECT dm.outcome FROM discovery_meetings dm WHERE dm.lead_id = ${id}
    ORDER BY dm.scheduled_at DESC, dm.booked_at DESC, dm.id DESC LIMIT 1
  ) = 'no_show' THEN 'no_show' ELSE ${status}::text END`;
}

/** A missing region is visible and filterable, never inherited from a company. */
export const leadRegionKey = (value: SQLWrapper | string) => sql`coalesce(nullif(btrim(${value}), ''), '-')`;
