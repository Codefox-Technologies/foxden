/**
 * Where Library keeps Foxden Admin's access feed, folded: the `access_feed` row for Admin's origin
 * (0015), read and written by every process that decides access, the app and the collab service alike.
 * The shared runtime (`@codefox/shared/contracts/feed-runtime`) polls, folds and decides; this is its
 * store, so a revocation one process folds is the next decision of every other, and the row's trigger
 * tells the collab service to decide again for every open connection (collab/room.ts).
 *
 * - `load` is on every request's path, so it costs one primary-key read: the entries come back only
 *   when the row's `version` moved since this process last read them.
 * - `save` merges into what is stored, under the row's lock, with the fold's own merge (idempotent and
 *   order-independent), so two processes polling at once never lose each other's entries, and the
 *   cursor only moves forward. A save that adds nothing changes nothing, and announces nothing.
 */
import { eq, sql } from "drizzle-orm";
import type { AccessFeedStore } from "@codefox/shared/contracts/feed-client.ts";
import { mergeAccessChanges, REVOCATION_CURSOR_START, type AccessChangeEntry, type AccessChangeState } from "@codefox/shared/contracts/revocations.ts";
import type { Db } from "@/lib/db/client";
import { accessFeed } from "@/lib/db/schema";

/** `origin` is read on every call: the store is unconfigured (and reads nothing) while it is null. */
export function storedFeed(db: () => Db, origin: () => string | null): AccessFeedStore {
  let held: { origin: string; version: number; state: AccessChangeState } | null = null;
  return {
    async load() {
      const at = origin();
      if (!at) return null;
      const known = held?.origin === at ? held.version : -1;
      const [row] = await db()
        .select({
          version: accessFeed.version,
          cursor: accessFeed.cursor,
          entries: sql<AccessChangeEntry[] | null>`CASE WHEN ${accessFeed.version} <> ${known} THEN ${accessFeed.entries} END`,
        })
        .from(accessFeed)
        .where(eq(accessFeed.origin, at));
      if (!row) return null;
      if (row.entries === null && held) return held.state;
      held = { origin: at, version: row.version, state: { cursor: row.cursor, entries: row.entries ?? [] } };
      return held.state;
    },

    async save(next) {
      const at = origin();
      if (!at) return;
      await db().transaction(async (tx) => {
        await tx.insert(accessFeed).values({ origin: at, cursor: REVOCATION_CURSOR_START }).onConflictDoNothing();
        const [stored] = await tx.select({ cursor: accessFeed.cursor, entries: accessFeed.entries }).from(accessFeed).where(eq(accessFeed.origin, at)).for("update");
        const merged = mergeAccessChanges(stored!, { nextCursor: next.cursor, entries: [...next.entries], servedAt: new Date().toISOString() });
        if (merged.cursor === stored!.cursor && sameEntries(merged.entries, stored!.entries)) return;
        await tx
          .update(accessFeed)
          .set({ cursor: merged.cursor, entries: [...merged.entries], version: sql`${accessFeed.version} + 1`, updatedAt: sql`now()` })
          .where(eq(accessFeed.origin, at));
      });
    },
  };
}

/** The cursor stored for `origin`: how far the install has folded Admin's feed, whoever folded it. */
export async function storedCursor(db: Db, origin: string): Promise<string> {
  const [row] = await db.select({ cursor: accessFeed.cursor }).from(accessFeed).where(eq(accessFeed.origin, origin));
  return row?.cursor ?? REVOCATION_CURSOR_START;
}

/** Whether two folds hold the same entries: a merge only adds an entry, or keeps the lower cursor of two. */
function sameEntries(a: readonly AccessChangeEntry[], b: readonly AccessChangeEntry[]): boolean {
  const key = (e: AccessChangeEntry) => `${e.kind}:${e.id}:${e.cursor}`;
  const seen = new Set(b.map(key));
  return a.length === b.length && a.every((e) => seen.has(key(e)));
}
