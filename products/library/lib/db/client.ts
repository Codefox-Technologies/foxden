import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { lazyPgClient } from "@codefox/shared/db/client.ts";
import { env } from "@/lib/config/env";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

/**
 * One pool per process, made on first use, so a module that imports only types or query helpers
 * loads (and `next build` collects pages) without a database. `globalThis` caching survives Next
 * dev hot reloads without leaking connections. The collab service imports this too, and LISTENs
 * through `pgClient()`, so nothing here may be Next-only.
 */
const pool = lazyPgClient({
  name: "library",
  connect: () => postgres(env().DATABASE_URL, { max: 10, idle_timeout: 30, connect_timeout: 10, onnotice: () => {} }),
  wrap: (sql) => drizzle(sql, { schema }),
});

export function pgClient(): ReturnType<typeof postgres> {
  return pool.get().sql;
}

/** The transaction every `getDb()` inside `rolledBack` answers with (a transaction is a database for its queries). */
const rolledBackTx = new AsyncLocalStorage<Db>();

export function getDb(): Db {
  return rolledBackTx.getStore() ?? pool.get().db;
}

class RollBack<T> extends Error {
  constructor(readonly value: T) {
    super("rolled back");
  }
}

/**
 * Runs `fn` as if for real and keeps nothing (save_page's `dry_run`): every `getDb()` inside it, however deep, is one
 * transaction that is rolled back at the end, and a `transaction()` inside it is a savepoint in it. Only for work
 * whose effects are all in this database: a NOTIFY travels with the commit, so nobody hears of it, but bytes put in
 * the file store are not taken back.
 */
export async function rolledBack<T>(fn: () => Promise<T>): Promise<T> {
  try {
    await pool.get().db.transaction(async (tx) => {
      throw new RollBack(await rolledBackTx.run(tx as unknown as Db, fn));
    });
  } catch (e) {
    if (e instanceof RollBack) return e.value as T;
    throw e;
  }
  throw new Error("rolledBack: the transaction committed");
}

/**
 * A database on one connection of its own, outside the pool, for work that holds a connection for as
 * long as somebody else takes (an export's reader): however many there are, the pool stays the app's.
 * `connection` sets session parameters at connect; `end()` it when done.
 */
export function dedicatedDb(connection: Partial<postgres.ConnectionParameters> = {}): { db: Db; end: () => Promise<void> } {
  const sql = postgres(env().DATABASE_URL, { max: 1, connect_timeout: 10, onnotice: () => {}, connection });
  return { db: drizzle(sql, { schema }), end: () => sql.end() };
}

/** Ends the pool (a script's last line, a test file's teardown); the next use opens a fresh one. */
export function closeDb(): Promise<void> {
  return pool.closeDb();
}
