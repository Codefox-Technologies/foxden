import { eq } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { calendars } from "@/lib/db/schema/calendar";
import { FALLBACK_TIME_ZONE } from "@/lib/admin/hours";
import { soleTenantId } from "@/lib/worklist/query";

/**
 * The tenant's zone: its calendar's IANA zone, else `FALLBACK_TIME_ZONE` (UTC). The one place that decides the default.
 *
 * Three fallbacks (a list's scrub, a campaign's retry verdict and its
 * caps) hard-coded Africa/Johannesburg, Codefox's own zone, so a fresh install anywhere read its callees' days in South
 * Africa. A fresh install has no calendar — first boot and the engine's `healFirstTenant` make the tenant, its client
 * and queue, never a calendar — and the install itself knows no zone (foxden init, the manifest and the env carry
 * none), so until Settings → Hours is first saved (it drafts the admin's own browser zone) the day is UTC's. A tenant
 * with a calendar keeps its zone: 0007 seeded Codefox's own, and nothing here moves it.
 */
export async function tenantZone(tenantId: string | null, q: DbOrTx = db): Promise<string> {
  if (!tenantId) return FALLBACK_TIME_ZONE;
  const [cal] = await q.select({ timeZone: calendars.timeZone }).from(calendars).where(eq(calendars.tenantId, tenantId));
  return cal?.timeZone ?? FALLBACK_TIME_ZONE;
}

/**
 * The reporting zone (plan 02 BK-1): the sole tenant's zone (`tenantZone`). One zone per tenant until per-client zones
 * (M4). Every "today" and "this week" in Cape is a day in this zone — the calls list's filter now, Reports next — so the
 * two always agree, wherever the browser is.
 */
export async function reportingZone(): Promise<string> {
  return tenantZone(await soleTenantId());
}
