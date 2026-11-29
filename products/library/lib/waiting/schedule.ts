/**
 * When a person's summary of what waits is looked at again (0082; lib/waiting/summary.ts). The lane keeps, for each
 * person, when their next period's hour comes (`waiting_summaries.next_at`) so it never reads everyone every five
 * minutes; a change to what decides that hour (their hour, zone or how often, or their organisation's) brings it
 * forward to now, and the lane works the right one out again. The period already told is kept, so this never sends a
 * second summary for one period.
 */
import { and, eq, gt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { waitingSummaries } from "@/lib/db/schema";

export async function lookAgain(db: DbOrTx, who: { organisationId: string; userId?: string }): Promise<void> {
  await db
    .update(waitingSummaries)
    .set({ nextAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(waitingSummaries.organisationId, who.organisationId), who.userId ? eq(waitingSummaries.userId, who.userId) : undefined, gt(waitingSummaries.nextAt, sql`now()`)));
}
