/**
 * Ends the sessions a killed process left `live`, which would otherwise never be cut into a version.
 * Every room holds a shared advisory lock on its page's key (`roomKey`) on one connection; a process that
 * dies, or loses that connection, loses its locks. The sweep takes the same key exclusively in the
 * transaction that ends the session, so it gets it only while no process has the page open, and a room
 * opening meanwhile waits. Two sweeps of one page queue, and the second finds it no longer live.
 * A page in `clash` is left as it is: a session end cannot cut it. The session's authors died with the
 * process, so the version names everyone whose edits the log still holds, or the page's last authors.
 */
import { sql } from "drizzle-orm";
import postgres from "postgres";
import type { Db } from "@/lib/db/client";
import { roomKey, roomLockName, type SessionHooks } from "@/lib/collab/hooks";

export interface RoomLocks {
  /** Held from before a room opens its session until it closes. */
  hold(pageId: string): Promise<void>;
  release(pageId: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * One connection of its own, never idled out or aged: a session-level lock lives and dies with its
 * connection. When it closes `onLost` is told (if any lock was held), and the next `hold` takes its lock
 * on a new one.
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
