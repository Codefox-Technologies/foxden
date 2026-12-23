import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { ObjectExistsError } from "@codefox/shared/storage/index.ts";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { deleteObject, getObject, putObject } from "@/lib/storage";

/**
 * An older version may still hold its bytes in its row until the worker has moved them, so every reader goes through
 * `readOriginal`, which takes either.
 */

/** The one key a version's original is kept under; `knowledge_versions_original_key_check` holds the row to it. */
export const originalKeyFor = (versionId: string): string => `knowledge-originals/${versionId}`;

/** An error's name, for a log line: never its message, which may hold an address or a path. */
const nameOf = (error: unknown): string => (error instanceof Error ? error.name : "error");
const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Writes a new version's original before its row exists, so a row never names bytes nobody kept. */
export async function storeOriginal(versionId: string, bytes: Buffer): Promise<string> {
  const key = originalKeyFor(versionId);
  try {
    await putObject(key, bytes);
  } catch (error) {
    console.error(`knowledge_original_write_failed: ${nameOf(error)}`);
    throw new AppError("knowledge_original_unavailable", 503, "The original file cannot be stored right now. Try again in a moment.");
  }
  return key;
}

/**
 * Takes back an original whose version was not saved, only once the database says there is no such row. When it
 * cannot say, the file stays: an unnamed file costs a little space, a row whose file is gone is a lost original.
 */
export async function discardOriginal(db: Database, versionId: string): Promise<void> {
  try {
    const rows = await db.execute(sql`select 1 from knowledge_versions where id = ${versionId} limit 1`);
    if (!rows.length) await deleteObject(originalKeyFor(versionId));
  } catch {
    console.warn("knowledge_original_left_in_store");
  }
}

/** A version's original bytes, from the store or, for a row not moved yet, from the row itself. */
export async function readOriginal(row: { original: Uint8Array | null; originalKey: string | null }): Promise<Uint8Array> {
  if (row.originalKey === null) return row.original!;
  try {
    return await getObject(row.originalKey);
  } catch (error) {
    // The store is another service on a linked box; its being away is not a fault in the request.
    console.error(`knowledge_original_read_failed: ${nameOf(error)}`);
    throw new AppError("knowledge_original_unavailable", 503, "The original file cannot be read right now. Try again in a moment.");
  }
}

/** How many originals one pass moves; the rest wait for the next pass. */
const MOVE_BATCH = 10;

export interface MoveOriginalsResult {
  /** Versions whose original is now the store's, and no longer in their row. */
  moved: number;
  /** Versions left in their row this pass: the store failed, or held other bytes under the key. */
  failed: number;
  /** Where the next pass starts; null once a pass has reached the end, so the next starts over. */
  next: string | null;
}

/**
 * Each file is written, read back and compared with the row's digest, and only then does one UPDATE empty the row's
 * copy, so the file is never in neither place.
 * `after` is the last id an earlier pass looked at, so rows that keep failing do not hold back the rows behind them.
 */
export async function moveKnowledgeOriginals(db: Database, after: string | null = null): Promise<MoveOriginalsResult> {
  const ids = (await db.execute(sql`select id from knowledge_versions
    where original is not null ${after === null ? sql`` : sql`and id > ${after}::uuid`} order by id limit ${MOVE_BATCH}`)) as unknown as { id: string }[];
  let moved = 0;
  let failed = 0;
  for (const { id } of ids) {
    try {
      // One row's bytes at a time: a version is up to 5 MiB.
      const rows = (await db.execute(sql`select original, sha256 from knowledge_versions where id = ${id} and original is not null`)) as unknown as { original: Uint8Array; sha256: string }[];
      if (!rows[0]) continue;
      const key = originalKeyFor(id);
      try {
        await putObject(key, Buffer.from(rows[0].original));
      } catch (error) {
        if (!(error instanceof ObjectExistsError)) throw error;
      }
      if (sha256Hex(await getObject(key)) !== rows[0].sha256) {
        console.warn(`knowledge_original_move_skipped version=${id}: the store holds other bytes under its key`);
        failed += 1;
        continue;
      }
      const updated = await db.execute(sql`update knowledge_versions set original = null, original_key = ${key}
        where id = ${id} and original is not null returning id`);
      if (updated.length) moved += 1;
    } catch (error) {
      console.warn(`knowledge_original_move_failed version=${id}: ${nameOf(error)}`);
      failed += 1;
    }
  }
  return { moved, failed, next: ids.length === MOVE_BATCH ? ids.at(-1)!.id : null };
}
