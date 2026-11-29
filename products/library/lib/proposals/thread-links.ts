/**
 * Where a review thread opens: on its suggestion's review, never the page itself, which
 * draws no review thread. Read by the notices that link to a thread (lib/comments/notice.ts, a reply or a
 * mention; lib/notifications/fanout/watch.ts, a new thread), so each takes its reader to the thread.
 */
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
