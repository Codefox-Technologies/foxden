/**
 * The sweeper (design §15.3 rule 2): bytes go only after continuous disuse longer than the retention
 * period (`LIBRARY_BLOB_RETENTION_DAYS`, whose comment in lib/config/env.ts says why it outlasts every
 * backup and rollback snapshot). `unreferenced_since` is kept by the triggers on `blob_refs`; the sweeper
 * only reads it, and then re-checks everything under the blob's row lock, one blob per transaction:
 *
 * - `FOR UPDATE` on the row, past the retention period. A referrer mid-transaction holds the row (its
 *   `holdBlob`, and the foreign key of the reference it writes), so the lock waits for it, and the
 *   re-check then finds the mark cleared.
 * - Then, in a second statement (a fresh snapshot, after the lock), that no reference, no version and no
 *   product's object (`suite_objects`, 0074) names the hash. A mark on a blob something refers to is stale (0001's trigger could leave one, 0013
 *   says how): it is cleared, so the retention period counts from the real last reference.
 * - The bytes are deleted while the lock is held, and the row after, in the same transaction. A
 *   crash between the two leaves a row with no bytes and no reference, which the next pass removes; a
 *   new upload of the same bytes waits on the lock, then writes a fresh row and places them again.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { BlobStore } from "./store";

export interface SweepResult {
  /** Hashes whose bytes and row were deleted. */
  deleted: string[];
  /** Candidates the re-check under the lock kept (a reference arrived). */
  kept: number;
  /** Staged files a crash left behind, removed. */
  staging: number;
}

const BATCH = 200;
/** A staged file older than this belongs to no upload still running. */
export const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export async function sweepBlobs(db: Db, store: BlobStore, opts: { retentionDays: number }): Promise<SweepResult> {
  const cutoff = sql`now() - make_interval(days => ${opts.retentionDays})`;
  const result: SweepResult = { deleted: [], kept: 0, staging: 0 };
  let after = "";
  for (;;) {
    const candidates = (await db.execute(sql`
      SELECT hash FROM blobs WHERE unreferenced_since < ${cutoff} AND hash > ${after} ORDER BY hash LIMIT ${BATCH}`)) as unknown as Array<{ hash: string }>;
    if (!candidates.length) break;
    for (const { hash } of candidates) {
      const gone = await db.transaction(async (tx) => {
        const locked = (await tx.execute(sql`SELECT hash FROM blobs WHERE hash = ${hash} AND unreferenced_since < ${cutoff} FOR UPDATE`)) as unknown as unknown[];
        if (!locked.length) return false;
        const used = (await tx.execute(sql`
          SELECT 1 FROM blob_refs WHERE hash = ${hash} UNION ALL SELECT 1 FROM versions WHERE blob_hash = ${hash}
          UNION ALL SELECT 1 FROM suite_objects WHERE hash = ${hash} LIMIT 1`)) as unknown as unknown[];
        if (used.length) {
          await tx.execute(sql`UPDATE blobs SET unreferenced_since = NULL WHERE hash = ${hash}`);
          return false;
        }
        await store.delete(hash);
        await tx.execute(sql`DELETE FROM blobs WHERE hash = ${hash}`);
        return true;
      });
      if (gone) result.deleted.push(hash);
      else result.kept++;
    }
    after = candidates[candidates.length - 1]!.hash;
  }
  result.staging = await store.cleanStaging(STAGING_MAX_AGE_MS);
  return result;
}
