import { sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/config/env";
import { createPgClient, type TxOf, poolMax } from "@codefox/shared/db/client";
import * as schema from "./schema";
import { viaToolRail } from "./tool-rail";

const globalForDb = globalThis as unknown as {
  __crmReportsDb?: Db;
  __crmQueriesDb?: Db;
};

/** One pool per process, pinned to `globalThis.__crmSql` so dev-mode hot reloads do not leak connections. */
export const { sql, db, closeDb } = createPgClient({
  name: "crm",
  connect: () =>
    postgres(env().DATABASE_URL, {
      max: poolMax(10),
      // Ten minutes, not 30 s: otherwise a page read for half a minute closes every connection, and the next
      // click pays for ten new ones.
      idle_timeout: 600,
      connect_timeout: 10,
      // No JIT: compiling a report's country expression took 15 s for a query that runs in half a second without
      // it.
      connection: { jit: "off" },
    }),
  wrap: (sql) => drizzle(sql, { schema }),
});

/**
 * A transaction opened on the MCP rail (`./tool-rail.ts`) says so to the database first, for migration
 * 0228's trigger to mark the contacts it makes or changes. Patched once on the pool's one `db`.
 */
const railed = db as typeof db & { __toolRail?: true };
if (!railed.__toolRail) {
  const open = db.transaction.bind(db);
  db.transaction = ((run, config) =>
    open(async (tx) => {
      if (viaToolRail()) await tx.execute(drizzleSql`SELECT set_config('fennec.via_tool', 'on', true)`);
      return run(tx);
    }, config)) as typeof db.transaction;
  railed.__toolRail = true;
}

export type Db = typeof db;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;

/**
 * Its own pool, for reports and the queries assistants write (`modules/query`), so slow widgets wait on
 * three connections and never on the ten every page and write shares. The limits travel in the startup
 * packet: Postgres stops a statement after five seconds, refuses a write whatever the SQL says, and never
 * JIT compiles.
 */
export const reportsDb = (): Db => (globalForDb.__crmReportsDb ??= readingDb("fennec-reports"));
export const queriesDb = (): Db => (globalForDb.__crmQueriesDb ??= readingDb("fennec-queries"));

function readingDb(name: string): Db {
  return drizzle(
    postgres(env().DATABASE_URL, {
      max: 3,
      idle_timeout: 30,
      connect_timeout: 10,
      connection: {
        statement_timeout: 5000,
        default_transaction_read_only: true,
        application_name: name,
        jit: "off",
      },
    }),
    { schema },
  );
}
