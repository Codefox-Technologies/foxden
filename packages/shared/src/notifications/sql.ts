/**
 * The notification feed and a person's notification choices over a raw
 * postgres.js connection: the same verbs as `./store.ts` and `./preferences.ts`
 * (the Drizzle adapters), for a product with no Drizzle at all (Arctic).
 *
 * The verbs, their options and every rule that is not a query are `./core.ts`'s,
 * so a bell reads the same wire whichever adapter wrote it, and
 * `tests/notifications-adapters.int.test.ts` runs one scenario against both on
 * a real Postgres. What this file adds is only the SQL.
 *
 * **The table stays in the product** (ports, never tables). It arrives by name,
 * with its column names where they differ from the defaults below, which are
 * the snake_case names the Drizzle products' tables already use. `created_at`
 * and `read_at` are `timestamptz`, as in every other product's feed.
 *
 * The connection is the product's `sql` (or a transaction's), passed straight
 * through and typed `unknown` for the reason `Conn` gives: a consumer resolves
 * postgres.js to its own copy. Rows come back as postgres.js returns them,
 * keyed by column name. This file imports no driver.
 */

import {
  preferenceStoreOver,
  sweepInBatches,
  SWEEP_BATCH,
  type Conn,
  type NotificationStore,
  type PreferenceRow,
  type PreferenceStore,
} from "./core.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The two shapes of a postgres.js `sql` this file uses: a tagged query, and a helper call (an identifier, rows to insert). */
interface Tag {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<any[]>;
  (value: unknown, ...rest: unknown[]): unknown;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const tag = (dbx: Conn) => dbx as Tag;

/** The product's notifications table, by name. */
export interface SqlNotificationsTable {
  table: string;
  /** Column names; state one only where yours differs. */
  id?: string;
  userId?: string;
  readAt?: string;
  createdAt?: string;
}

/**
 * The suite's notification store over a raw table. `write` takes rows keyed by
 * column name; a column a row leaves out is written as null (or its default,
 * where every row leaves it out).
 */
export function createSqlNotificationStore<TRow = Record<string, unknown>>(options: SqlNotificationsTable): NotificationStore<TRow> {
  const id = options.id ?? "id";
  const userId = options.userId ?? "user_id";
  const readAt = options.readAt ?? "read_at";
  const createdAt = options.createdAt ?? "created_at";

  /** The scope every per-person verb shares: this person, optionally unread, these ids, the product's own condition. */
  const mine = (sql: Tag, user: string, ids: readonly string[] | undefined, where: unknown, unread: boolean) => sql`
    ${sql(userId)} = ${user}
    ${unread ? sql`and ${sql(readAt)} is null` : sql``}
    ${ids ? sql`and ${sql(id)} = any(${[...ids]})` : sql``}
    ${where ? sql`and (${where})` : sql``}`;

  return {
    async write(dbx, rows) {
      const list = Array.isArray(rows) ? rows : [rows];
      if (list.length === 0) return [];
      const sql = tag(dbx);
      const columns = [...new Set(list.flatMap((r) => Object.keys(r)))];
      const filled = list.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null])));
      return (await sql`insert into ${sql(options.table)} ${sql(filled, columns)} returning *`) as TRow[];
    },

    async list(dbx, user, opts = {}) {
      const sql = tag(dbx);
      const createdMs = sql`date_trunc('milliseconds', ${sql(createdAt)})`;
      return (await sql`
        select * from ${sql(options.table)}
         where ${sql(userId)} = ${user}
           ${opts.unreadOnly ? sql`and ${sql(readAt)} is null` : sql``}
           ${opts.before ? sql`and (${createdMs}, ${sql(id)}) < (${opts.before.createdAt}::timestamptz, ${opts.before.id})` : sql``}
           ${opts.where ? sql`and (${opts.where})` : sql``}
         order by ${createdMs} desc, ${sql(id)} desc
         ${opts.limit !== undefined ? sql`limit ${opts.limit}` : sql``}`) as TRow[];
    },

    async unreadCount(dbx, user, opts = {}) {
      const sql = tag(dbx);
      const [row] = await sql`select count(*)::int as n from ${sql(options.table)} where ${mine(sql, user, undefined, opts.where, true)}`;
      return Number(row?.n ?? 0);
    },

    async markRead(dbx, user, ids, opts = {}) {
      if (ids && ids.length === 0) return 0;
      const sql = tag(dbx);
      const rows = await sql`
        update ${sql(options.table)} set ${sql(readAt)} = now()
         where ${mine(sql, user, ids, opts.where, true)}
        returning ${sql(id)}`;
      return rows.length;
    },

    async clear(dbx, user, ids, opts = {}) {
      if (ids && ids.length === 0) return 0;
      const sql = tag(dbx);
      const rows = await sql`delete from ${sql(options.table)} where ${mine(sql, user, ids, opts.where, false)} returning ${sql(id)}`;
      return rows.length;
    },

    async sweep(dbx, { olderThan, batch = SWEEP_BATCH }) {
      const sql = tag(dbx);
      return sweepInBatches(
        batch,
        async (limit) =>
          (await sql`select ${sql(id)} as id from ${sql(options.table)} where ${sql(createdAt)} < ${olderThan} limit ${limit}`).map((r) => String(r.id)),
        async (ids) => (await sql`delete from ${sql(options.table)} where ${sql(id)} = any(${ids}) returning ${sql(id)}`).length,
      );
    },
  };
}

/** The product's preferences table, by name: one row per person per topic changed, `(user, topic)` unique. */
export interface SqlPreferencesTable {
  table: string;
  /** Column names; state one only where yours differs. */
  userId?: string;
  topic?: string;
  inbox?: string;
  emailWhen?: string;
  updatedAt?: string;
}

/** The suite's preference store (`./core.ts`) over a raw table. */
export function createSqlPreferenceStore(options: SqlPreferencesTable): PreferenceStore {
  const userId = options.userId ?? "user_id";
  const topic = options.topic ?? "topic";
  const inbox = options.inbox ?? "inbox";
  const emailWhen = options.emailWhen ?? "email_when";
  const updatedAt = options.updatedAt ?? "updated_at";
  const fields = (sql: Tag) => sql`${sql(userId)} as "userId", ${sql(topic)} as "topic", ${sql(inbox)} as "inbox", ${sql(emailWhen)} as "email"`;

  return preferenceStoreOver({
    async ofPerson(dbx, user) {
      const sql = tag(dbx);
      return (await sql`select ${fields(sql)} from ${sql(options.table)} where ${sql(userId)} = ${user}`) as PreferenceRow[];
    },
    async ofTopic(dbx, userIds, id) {
      const sql = tag(dbx);
      return (await sql`
        select ${fields(sql)} from ${sql(options.table)}
         where ${sql(userId)} = any(${[...userIds]}) and ${sql(topic)} = ${id}`) as PreferenceRow[];
    },
    async upsert(dbx, rows) {
      const sql = tag(dbx);
      const values = rows.map((r) => ({ [userId]: r.userId, [topic]: r.topic, [inbox]: r.inbox, [emailWhen]: r.email }));
      await sql`
        insert into ${sql(options.table)} ${sql(values, [userId, topic, inbox, emailWhen])}
        on conflict (${sql(userId)}, ${sql(topic)}) do update
           set ${sql(inbox)} = excluded.${sql(inbox)},
               ${sql(emailWhen)} = excluded.${sql(emailWhen)},
               ${sql(updatedAt)} = now()`;
    },
  });
}
