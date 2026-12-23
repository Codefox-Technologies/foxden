import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";

/**
 * In id order, in one statement. Whatever writes a record's portal rows takes this first, before any row:
 * the projection, and an approval's command before the approval's row.
 */
export async function lockProjections(tx: Tx, ids: Id[]): Promise<void> {
  if (!ids.length) return;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('portal:' || x::text, 0)) FROM (SELECT DISTINCT x FROM unnest(${`{${ids.join(",")}}`}::uuid[]) x ORDER BY x) s`);
}
