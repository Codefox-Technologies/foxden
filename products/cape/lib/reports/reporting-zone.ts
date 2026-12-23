import { eq } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { calendars } from "@/lib/db/schema/calendar";
import { FALLBACK_TIME_ZONE } from "@/lib/admin/hours";
import { soleTenantId } from "@/lib/worklist/query";

/**
 * The one place that decides the default zone: UTC until Settings → Hours is first saved. Never hard-code a country's
 * zone.
 */
export async function tenantZone(tenantId: string | null, q: DbOrTx = db): Promise<string> {
  if (!tenantId) return FALLBACK_TIME_ZONE;
  const [cal] = await q.select({ timeZone: calendars.timeZone }).from(calendars).where(eq(calendars.tenantId, tenantId));
  return cal?.timeZone ?? FALLBACK_TIME_ZONE;
}

/** Every "today" and "this week" in Cape is a day in this zone, wherever the browser is. */
export async function reportingZone(): Promise<string> {
  return tenantZone(await soleTenantId());
}
