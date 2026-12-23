import { and, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { leads } from "@/db/schema";

/**
 * Invisible to a real partner and obstructive to a list import. Counted in the database, not in
 * `lib/rate-limit.ts`, whose in-process state is not shared between processes and is lost on every deploy.
 * The partner's leads in the window are the count.
 */
export const PER_HOUR = 10;
const PER_DAY = 40;

/**
 * Counts leads credited to them. A submission over the line is still recorded as a delivery, but makes no
 * lead.
 */
export async function partnerOverQuota(
  db: DbOrTx,
  partnerId: string,
  now = new Date(),
): Promise<boolean> {
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60_000);
  const hourAgo = new Date(now.getTime() - 60 * 60_000);
  const [row] = await db
    .select({
      // The condition is embedded, not interpolated: a bare `Date` in a `sql` template reaches the driver as a
      // parameter it cannot bind, and the query throws.
      hour: sql<number>`count(*) filter (where ${gte(leads.createdAt, hourAgo)})::int`,
      day: sql<number>`count(*)::int`,
    })
    .from(leads)
    .where(and(eq(leads.partnerId, partnerId), gte(leads.createdAt, dayAgo)));
  return (row?.hour ?? 0) >= PER_HOUR || (row?.day ?? 0) >= PER_DAY;
}
