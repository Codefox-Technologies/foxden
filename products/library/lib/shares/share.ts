/**
 * A share (design §8.4, 0021): its row as every part of shares reads it, what makes one live, and the pin
 * it hands the delivery boundary (lib/outsiders/deliver.ts).
 */
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { and, eq, gt, isNull, or, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { shares } from "@/lib/db/schema";
import type { Pin } from "@/lib/outsiders/deliver";
import { isOutsideToken } from "@/lib/outside/host";

export type ShareRow = typeof shares.$inferSelect;

/** Live: not revoked, not withdrawn by a purge, not past its expiry, and not of a page in a deleted space. Only a live share reaches anyone or pins its page. */
export const liveShare = (now: Date | SQL = sql`now()`): SQL =>
  and(isNull(shares.revokedAt), isNull(shares.withdrawnAt), or(isNull(shares.expiresAt), gt(shares.expiresAt, now as Date)), sql`NOT ${inDeletedSpace}`)!;

/** The share's page is in a deleted space (0094, lib/spaces/lifecycle.ts): it reaches nobody until the space is restored. */
const inDeletedSpace = sql`EXISTS (SELECT 1 FROM pages sp JOIN spaces ss ON ss.id = sp.space_id WHERE sp.id = ${shares.pageId} AND ss.deleted_at IS NOT NULL)`;

/** What the share serves: its pinned version, the latest at this view, or nothing (its pin has gone). */
export const pinOf = (share: Pick<ShareRow, "followsLatest" | "versionId">): Pin => (share.followsLatest ? "latest" : share.versionId ? { versionId: share.versionId } : null);

/** The share a link's token opens, live or not (the page says which it is); null for none. */
export async function shareByToken(db: DbOrTx, token: string): Promise<ShareRow | null> {
  if (!isOutsideToken(token) || token.length !== 43) return null;
  // A share of a page in a deleted space answers as an unknown link does, as a deleted room's links do.
  const [row] = await db.select().from(shares).where(and(eq(shares.tokenHash, sha256Hex(token)), sql`NOT ${inDeletedSpace}`));
  return row ?? null;
}

/** Where the share stands now, for whoever opens it. */
export function shareState(share: ShareRow, now = new Date()): "live" | "revoked" | "withdrawn" | "expired" {
  if (share.revokedAt) return "revoked";
  if (share.withdrawnAt) return "withdrawn";
  if (share.expiresAt && share.expiresAt <= now) return "expired";
  return "live";
}
