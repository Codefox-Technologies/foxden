import { sql } from "drizzle-orm";
import type { DbOrTx } from "./client";

/**
 * Serialize every writer that takes the same `key` until its transaction ends.
 *
 * An advisory lock rather than `FOR UPDATE` on a row: it also covers a set with
 * no rows yet (a cap, an empty list, the next free slug), there is one
 * contention point so two writers cannot deadlock on each other, and it never
 * conflicts with the `FOR KEY SHARE` that an insert or a stage move takes on a
 * row its foreign key points at. Hashed with `hashtext`, so a key is any string.
 */
export async function advisoryLock(tx: DbOrTx, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}
