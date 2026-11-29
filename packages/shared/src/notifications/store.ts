/**
 * The in-app notification feed: write a row for a person, list their feed
 * newest first, count what is unread, mark read, clear, and sweep old rows.
 *
 * **Why this is here.** Corsac, Pulse's API and Library each kept a
 * `notifications` table with the same five verbs written out by hand: list a
 * person's rows newest first, count the unread, mark some or all read, delete
 * some or all, and (Library) drop what is past retention. The bell that draws
 * them is already shared (`packages/brand/react/Notifications.tsx`); this is
 * the half behind it.
 *
 * **The table stays in the product** (`AGENTS.md`: ports, never tables), the
 * same seam `keys/api-keys.ts` uses. It arrives as {@link NotificationsTable}:
 * the Drizzle table plus the names of the columns this file touches, and every
 * extra rule a product has (Library's organisation, its `in_inbox` flag) is a
 * condition the product builds with its own drizzle and passes as `where`.
 * Each product's table must carry the columns named here, and the compiler
 * cannot check that.
 *
 * What is deliberately NOT here: what a notification says (each product's
 * columns for that differ, and are written through {@link NotificationStore.write}
 * as it builds them), who a notification goes to, Pulse's email and realtime
 * push, and Library's per-topic choices, coalescing and digest, which are
 * Library's rules about its own rows.
 */

import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { sweepInBatches, SWEEP_BATCH, type Condition, type Conn, type NotificationStore } from "./core.ts";

export type { Conn, ListOptions, NotificationCursor, NotificationStore, ScopeOptions } from "./core.ts";
export { SWEEP_BATCH } from "./core.ts";

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Col = any;

/** The product's notifications table, named by the columns this file touches. */
export interface NotificationsTable {
  /** The Drizzle table itself: the insert / update / select / delete target. */
  table: { $inferSelect: unknown };
  /** Property names; state one only where yours differs. */
  id?: string;
  userId?: string;
  readAt?: string;
  createdAt?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface AnyDb {
  select: (fields?: Record<string, unknown>) => any;
  insert: (table: unknown) => any;
  update: (table: unknown) => any;
  delete: (table: unknown) => any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

type RowOf<T extends NotificationsTable> = T["table"]["$inferSelect"];

export function createNotificationStore<TTable extends NotificationsTable>(
  options: TTable,
): NotificationStore<RowOf<TTable>> {
  const cols = options.table as unknown as Record<string, Col>;
  const id = options.id ?? "id";
  const userId = options.userId ?? "userId";
  const readAt = options.readAt ?? "readAt";
  const createdAt = options.createdAt ?? "createdAt";
  const asDb = (dbx: Conn) => dbx as AnyDb;
  const mine = (user: string, ids: readonly string[] | undefined, where: Condition, unread: boolean) =>
    and(
      eq(cols[userId], user),
      unread ? isNull(cols[readAt]) : undefined,
      ids ? inArray(cols[id], [...ids]) : undefined,
      where as never,
    );

  return {
    async write(dbx, rows) {
      const list = Array.isArray(rows) ? rows : [rows];
      if (list.length === 0) return [];
      return asDb(dbx).insert(options.table).values(list).returning();
    },

    async list(dbx, user, opts = {}) {
      const createdMs = sql`date_trunc('milliseconds', ${cols[createdAt]})`;
      const query = asDb(dbx)
        .select()
        .from(options.table)
        .where(
          and(
            eq(cols[userId], user),
            opts.unreadOnly ? isNull(cols[readAt]) : undefined,
            opts.before
              ? sql`(${createdMs}, ${cols[id]}) < (${opts.before.createdAt}::timestamptz, ${opts.before.id})`
              : undefined,
            opts.where as never,
          ),
        )
        .orderBy(desc(createdMs), desc(cols[id]));
      return opts.limit !== undefined ? query.limit(opts.limit) : query;
    },

    async unreadCount(dbx, user, opts = {}) {
      const [row] = await asDb(dbx)
        .select({ n: sql<number>`count(*)::int` })
        .from(options.table)
        .where(mine(user, undefined, opts.where, true));
      return row?.n ?? 0;
    },

    async markRead(dbx, user, ids, opts = {}) {
      if (ids && ids.length === 0) return 0;
      const rows = await asDb(dbx)
        .update(options.table)
        .set({ [readAt]: new Date() })
        .where(mine(user, ids, opts.where, true))
        .returning({ id: cols[id] });
      return rows.length;
    },

    async clear(dbx, user, ids, opts = {}) {
      if (ids && ids.length === 0) return 0;
      const rows = await asDb(dbx)
        .delete(options.table)
        .where(mine(user, ids, opts.where, false))
        .returning({ id: cols[id] });
      return rows.length;
    },

    async sweep(dbx, { olderThan, batch = SWEEP_BATCH }) {
      return sweepInBatches(
        batch,
        async (limit) =>
          ((await asDb(dbx).select({ id: cols[id] }).from(options.table).where(lt(cols[createdAt], olderThan)).limit(limit)) as Array<{ id: string }>).map((r) => r.id),
        async (ids) => (await asDb(dbx).delete(options.table).where(inArray(cols[id], ids)).returning({ id: cols[id] })).length,
      );
    },
  };
}
