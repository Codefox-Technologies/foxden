import { and, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { leads } from "@/db/schema";

/**
 * How many referrals one partner may send (Phase 3, S-8).
 *
 * Set to be invisible to a real partner and obstructive to a list import. A
 * partner introducing fifty companies at once is not a referral scheme, it is a
 * list purchase, and it would arrive with none of the consent story the
 * one-at-a-time form has.
 *
 * ## Counted in the database, not in `lib/rate-limit.ts`
 *
 * The in-process limiter is right for the thing it guards — hammering a route
 * from one IP — and wrong for this. Its state is a module-level `Map`: not
 * shared between the Next server and the worker, not shared across processes,
 * and wiped on every deploy. A cap that resets when somebody ships is not a cap
 * on a day's submissions.
 *
 * The leads this partner already has, in the window, IS the count. It is exact,
 * it survives restarts, and `leads_partner_idx` already exists for it.
 */
export const PER_HOUR = 10;
const PER_DAY = 40;

/**
 * True when this partner is already at either limit.
 *
 * Counts leads CREDITED to them — which is what a submission produces and what a
 * list import would produce fifty of. A submission that arrives over the line is
 * evidence, not a lead: the delivery is still recorded so somebody can see what
 * was attempted, and nothing reaches the funnel.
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
      // The condition is embedded rather than interpolated: a bare `Date` in a
      // `sql` template reaches the driver as a parameter it cannot bind, and the
      // whole query throws.
      hour: sql<number>`count(*) filter (where ${gte(leads.createdAt, hourAgo)})::int`,
      day: sql<number>`count(*)::int`,
    })
    .from(leads)
    .where(and(eq(leads.partnerId, partnerId), gte(leads.createdAt, dayAgo)));
  return (row?.hour ?? 0) >= PER_HOUR || (row?.day ?? 0) >= PER_DAY;
}
