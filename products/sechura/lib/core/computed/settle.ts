import { sql } from "drizzle-orm";
import { one, type Tx } from "@/lib/db/tx";
import type { Id } from "../types";

/**
 * Settled: no outstanding invalidation on the records and fields read, or, with `since`, none at least
 * that old (a row dirtied after the epoch doesn't hold this change back). Pass the consumer's transaction:
 * the check and the value read belong in one snapshot. Checking only the records read is enough, because a
 * dirty input keeps each of its readers dirty too.
 */
export async function isSettled(tx: Tx, recordIds: Id[], opts: { fieldIds?: Id[]; since?: string } = {}): Promise<boolean> {
  if (!recordIds.length) return true;
  const hit = await one(tx, sql`
    SELECT 1 FROM computed_dirty
    WHERE record_id = ANY(ARRAY[${sql.join(recordIds.map((r) => sql`${r}`), sql`, `)}]::uuid[])
      ${opts.fieldIds?.length ? sql`AND field_id = ANY(ARRAY[${sql.join(opts.fieldIds.map((f) => sql`${f}`), sql`, `)}]::uuid[])` : sql``}
      ${opts.since ? sql`AND pending_since <= ${opts.since}::bigint` : sql``}
    LIMIT 1`);
  return !hit;
}
