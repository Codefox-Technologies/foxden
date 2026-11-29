import { and, eq, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { acquisitionObservationRevisions } from "@/db/schema";

type RevisionValues = Omit<
  typeof acquisitionObservationRevisions.$inferInsert,
  "id" | "sourceItemId" | "revisionNumber" | "payloadHash"
>;

/**
 * The revision holding this payload for this source item: the one it already
 * has when the item has carried exactly this payload before, else a new one
 * numbered after the last.
 *
 * `acquisition_observation_revisions` is unique on (source_item_id,
 * payload_hash) — a payload is stored once per item. A signal that goes back to
 * an earlier state (an engagement rollup whose 90-day window slides back to last
 * week's counts, a job post edited and then reverted) is therefore that earlier
 * revision again. Both writers compared the new hash only against the CURRENT
 * revision, so A → B → A inserted A a second time and raised 23505 — inside the
 * first-party collector's single transaction, which took every company's signal
 * for the day down with it.
 *
 * `reused` tells the caller the item went BACK to a revision it scored before:
 * a score job keyed on the revision id alone would be the one already done, and
 * the prospect would keep the score of the payload it just left.
 */
export async function revisionFor(
  tx: DbOrTx,
  sourceItemId: string,
  payloadHash: string,
  values: RevisionValues,
): Promise<{ id: string; reused: boolean }> {
  const [seen] = await tx
    .select({ id: acquisitionObservationRevisions.id })
    .from(acquisitionObservationRevisions)
    .where(and(
      eq(acquisitionObservationRevisions.sourceItemId, sourceItemId),
      eq(acquisitionObservationRevisions.payloadHash, payloadHash),
    ))
    .limit(1);
  if (seen) return { id: seen.id, reused: true };

  const [latest] = await tx
    .select({ number: acquisitionObservationRevisions.revisionNumber })
    .from(acquisitionObservationRevisions)
    .where(eq(acquisitionObservationRevisions.sourceItemId, sourceItemId))
    .orderBy(dsql`${acquisitionObservationRevisions.revisionNumber} DESC`)
    .limit(1);
  const id = newId("acqorev");
  await tx.insert(acquisitionObservationRevisions).values({
    ...values,
    id,
    sourceItemId,
    revisionNumber: (latest?.number ?? 0) + 1,
    payloadHash,
  });
  return { id, reused: false };
}
