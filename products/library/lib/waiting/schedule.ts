/**
 * The period already told is kept, so bringing the next look forward never sends a second summary for one
 * period.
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
