import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { fennecLink } from "@/lib/db/schema";
import { fennecPeer } from "@/lib/config/env";

/**
 * A campaign goes only when a read of Fennec went to the end within this long, with an answer no further behind
 * Fennec's own clock than this.
 */
export const FENNEC_FRESH_MS = 60_000;

export type LinkState = typeof fennecLink.$inferSelect;

export async function linkState(dbx: DbOrTx): Promise<LinkState> {
  const [row] = await dbx.select().from(fennecLink).where(eq(fennecLink.id, 1)).limit(1);
  if (row) return row;
  // The migration writes the row; a database restored without it gets it back.
  await dbx.insert(fennecLink).values({ id: 1 }).onConflictDoNothing();
  return (await dbx.select().from(fennecLink).where(eq(fennecLink.id, 1)).limit(1))[0]!;
}

export const linked = (): boolean => fennecPeer() !== null;

export function isFresh(state: Pick<LinkState, "freshAt">, now: Date): boolean {
  return state.freshAt !== null && now.getTime() - state.freshAt.getTime() <= FENNEC_FRESH_MS;
}

export async function mirroredCounts(dbx: DbOrTx): Promise<{ mirrored: number; archived: number }> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS mirrored, count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived
    FROM contacts WHERE managed_by = 'fennec'`)) as unknown as Array<{ mirrored: number; archived: number }>;
  return { mirrored: row?.mirrored ?? 0, archived: row?.archived ?? 0 };
}
