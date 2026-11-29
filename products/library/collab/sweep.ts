/**
 * Sessions a dead collab process left open (design §6.3, §6.6). A room ends its page's session when
 * everyone has left or nobody has typed for `SESSION_IDLE_MS`; a process that is killed or crashes
 * ends none, and its pages would stay `live`, their session never cut into a version, until someone
 * happened to open them again. The sweep ends them through the session hooks.
 *
 * Which pages are open is Postgres's to know, not any one process's: every room holds a shared
 * advisory lock on its page's key (`roomKey`) for as long as it is open, on a connection its process
 * keeps for nothing else (`holdRooms`). A process that dies loses that connection, and with it every
 * lock it held. So does a process whose connection alone dies (a restarted or partitioned database,
 * a terminated backend): it closes every room, and their clients reconnect to rooms that hold their
 * locks again on a new connection. The sweep takes the same key exclusively, in a transaction it keeps open while it ends
 * the session, so it gets the key only while no process has the page open, and a room opening
 * meanwhile waits until the end is done and then opens the page again (`open`: idle to live).
 * Several processes may sweep at once: two sweeps of one page queue on the key, and the second
 * finds the page no longer live.
 *
 * Swept: a page that is `live`, open in no process, and written to by nobody (`doc_state.updated_at`,
 * which every append, open and state change moves) for the idle period. A page in `clash` is left as
 * it is: a session end cannot cut it, and its clashes are resolved from the page with or without a
 * room. The session's authors died with the process, so the version names everyone whose edits the
 * log still holds, or, when a compaction or a purge has folded them into the snapshot, the page's
 * last authors. A page that cannot be ended is logged and left for the next sweep; the rest go on.
 */
import { sql } from "drizzle-orm";
import postgres from "postgres";
import type { Db } from "@/lib/db/client";
import { roomKey, roomLockName, type SessionHooks } from "@/lib/collab/hooks";

export interface RoomLocks {
  /** Held from before a room opens its session until it closes. */
  hold(pageId: string): Promise<void>;
  release(pageId: string): Promise<void>;
  /** Drops every lock this process holds and gives its connection back. */
  close(): Promise<void>;
}

/**
 * This process's room locks, on one connection of their own, made from `pool`'s options the way
 * postgres.js makes its LISTEN connection (one, never idled out or aged) when the first room opens.
 * A session-level lock lives and dies with its connection, so the moment it closes every lock is
 * gone: `onLost` is told (if any was held), and the next `hold` takes its lock on a new connection.
 * A query is never sent down a connection known to be closed.
 */
export function holdRooms(pool: postgres.Sql, onLost: () => void): RoomLocks {
  let held = new Set<string>();
  let closed = false;
  let client: postgres.Sql | null = null;
  const lost = () => {
    if (closed || held.size === 0) return;
    held = new Set();
    onLost();
  };
  const connection = () =>
    (client ??= postgres({ ...pool.options, max: 1, idle_timeout: null, max_lifetime: null, fetch_types: false, onclose: lost } as unknown as postgres.Options<{}>));
  return {
    async hold(pageId) {
      if (closed) throw new Error("collab: the room locks are closed");
      await connection().unsafe("SELECT pg_advisory_lock_shared(hashtextextended($1, 0))", [roomLockName(pageId)]);
      held.add(pageId);
    },
    // Not held on this connection (it closed since, or `close` ran): there is nothing to give back.
    async release(pageId) {
      if (closed || !held.delete(pageId)) return;
      await connection().unsafe("SELECT pg_advisory_unlock_shared(hashtextextended($1, 0))", [roomLockName(pageId)]);
    },
    async close() {
      closed = true;
      held.clear();
      const ending = client;
      client = null;
      // Queued behind any release still on its way, which a connection runs in order.
      await ending?.unsafe("SELECT pg_advisory_unlock_all()").catch(() => {});
      await ending?.end();
    },
  };
}

/** Ends every orphaned live session (see above) and answers which pages it ended. */
export async function sweepOrphanedSessions(db: Db, hooks: SessionHooks, idleMs: number, log = (m: string, e: unknown) => console.error(m, e)): Promise<string[]> {
  const stale = sql`state = 'live' AND updated_at < now() - make_interval(secs => ${idleMs / 1000})`;
  const rows = await db.execute<{ page_id: string }>(sql`SELECT page_id FROM doc_state WHERE ${stale}`);
  const ended: string[] = [];
  for (const { page_id: pageId } of rows) {
    const swept = await db
      .transaction(async (tx) => {
        const [lock] = await tx.execute<{ free: boolean }>(sql`SELECT pg_try_advisory_xact_lock(${roomKey(pageId)}) AS free`);
        if (!lock?.free) return false;
        // Under the key, again: a room may have opened, written and closed since the list was read.
        const still = await tx.execute(sql`SELECT 1 FROM doc_state WHERE page_id = ${pageId} AND ${stale}`);
        if (still.length === 0) return false;
        const [named] = await tx.execute<{ ids: string[] | null }>(sql`
          SELECT coalesce(
            (SELECT array_agg(DISTINCT author_id) FROM doc_updates WHERE page_id = ${pageId}),
            (SELECT author_ids FROM versions WHERE page_id = ${pageId} ORDER BY number DESC LIMIT 1)
          ) AS ids`);
        await hooks.end(pageId, { authorIds: named?.ids ?? [] });
        return true;
      })
      .catch((err) => (log(`collab: the sweep could not end ${pageId}`, err), false));
    if (swept) ended.push(pageId);
  }
  return ended;
}
