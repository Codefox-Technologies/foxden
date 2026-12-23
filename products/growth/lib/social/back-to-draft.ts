import { and, eq, inArray } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { postAttempts, postTargets } from "@/lib/db/schema";

/**
 * Lines that were tried are closed and kept as history; the rest go with their frozen renditions. Run inside the
 * transaction that holds the post's row.
 */
export async function closeLinesForDraft(tx: DbOrTx, postId: string, by: Pick<User, "id">, now: Date): Promise<void> {
  const tried = await tx.select().from(postTargets).where(and(eq(postTargets.postId, postId), inArray(postTargets.state, ["failed", "skipped"])));
  if (tried.length)
    await tx.insert(postAttempts).values(
      tried.map((t) => ({ postId, accountId: t.accountId, network: t.network, state: t.state, failure: t.failure, failureDetail: t.failureDetail, attempts: t.attempts, firstAttemptAt: t.firstAttemptAt, closedAt: now, closedBy: by.id })),
    );
  await tx.delete(postTargets).where(and(eq(postTargets.postId, postId), inArray(postTargets.state, ["queued", "failed", "skipped"])));
}

/** No frozen renditions, no ask, out of the queue. */
export const BACK_TO_DRAFT_ROW = { state: "draft" as const, frozen: null, frozenVersion: null, askedBy: null, askedAt: null, askedFor: null, askNote: null, askedVersion: null, askedFrom: null, inQueue: false };
