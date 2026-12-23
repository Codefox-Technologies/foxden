/**
 * Bytes go only after continuous disuse longer than `LIBRARY_BLOB_RETENTION_DAYS`. Everything is
 * re-checked under the blob's row lock, one blob per transaction:
 * - `FOR UPDATE` waits for a referrer mid-transaction, and the re-check then finds the mark cleared.
 * - Then, in a second statement (a fresh snapshot, after the lock), that no reference, version or
 * product's object names the hash. A stale mark is cleared, so the period counts from the real last
 * reference.
 * - The bytes are deleted while the lock is held, and the row after. A crash between the two leaves a row
 * the next pass removes; a new upload of the same bytes waits on the lock.
 */
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import type { BlobStore } from "./store";

export interface SweepResult {
  deleted: string[];
  /** Candidates the re-check under the lock kept (a reference arrived). */
  kept: number;
  staging: number;
}

const BATCH = 200;
/** A staged file older than this belongs to no upload still running. */
const STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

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
