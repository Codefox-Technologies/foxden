import { and, eq, ne, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { watchItems } from "@/lib/db/schema";

/** Take this before reading either the list or its settings for a change that depends on both. */
export async function lockWatchList(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.watch_items'))`);
}

/** Count only active items, leaving out the old version of an item being edited. */
export async function watchUsage(dbx: DbOrTx, except?: string): Promise<{ words: number; items: number }> {
  const [row] = await dbx
    .select({ words: sql<number>`coalesce(sum(jsonb_array_length(${watchItems.terms})), 0)::int`, items: sql<number>`count(*)::int` })
    .from(watchItems)
    .where(and(eq(watchItems.state, "on"), except ? ne(watchItems.id, except) : undefined));
  return { words: Number(row?.words ?? 0), items: Number(row?.items ?? 0) };
}
