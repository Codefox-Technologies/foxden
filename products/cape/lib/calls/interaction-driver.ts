import { sql, type SQL } from "drizzle-orm";
import { driverConfig } from "@/lib/driver/config";

/** Wrap-up can arrive after a switch. Only calls without any bound leg
 * need the historical fallback to the running provider. */
export function interactionDriver(interactionId: SQL, fallback = sql`${driverConfig().id}`) {
  return sql`COALESCE((
    SELECT b.driver FROM legs l
    JOIN adapter_bindings b ON b.our_kind = 'leg' AND b.our_id = l.id
    WHERE l.interaction_id = ${interactionId}
    ORDER BY l.started_at, l.id LIMIT 1
  ), ${fallback})`;
}
