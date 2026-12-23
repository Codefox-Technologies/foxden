/** The page itself draws no review thread. */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { proposals, proposalThreads } from "@/lib/db/schema";

/** `/p/<page>/proposals/<proposal>#thread-<id>` for a review thread; null for any other thread. */
export async function reviewThreadHref(db: DbOrTx, organisationId: string, threadId: string): Promise<string | null> {
  const [row] = await db
    .select({ pageId: proposals.pageId, proposalId: proposals.id })
    .from(proposalThreads)
    .innerJoin(proposals, and(eq(proposals.organisationId, proposalThreads.organisationId), eq(proposals.id, proposalThreads.proposalId)))
    .where(and(eq(proposalThreads.organisationId, organisationId), eq(proposalThreads.threadId, threadId)));
  return row ? `/p/${row.pageId}/proposals/${row.proposalId}#thread-${threadId}` : null;
}
