import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/config/env";
import { createPgClient, type TxOf } from "@codefox/shared/db/client";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as {
  __crmReportsDb?: Db;
};

/**
 * Single connection pool per process, pinned to `globalThis.__crmSql` so
 * Next.js dev-mode hot reloads do not leak connections.
 */
export const { sql, db, closeDb } = createPgClient({
  name: "crm",
  connect: () =>
    postgres(env().DATABASE_URL, {
      max: 10,
      // Ten minutes, not 30 s: a page read for half a minute closed every
      // connection, and the next click paid for ten new ones (sign-in and type
      // lookup each), 0.2 to 0.7 s on the Overview.
      idle_timeout: 600,
      connect_timeout: 10,
      // No JIT: compiling a report's country expression took 15 s on the
      // production copy for a query that runs in half a second without it.
      connection: { jit: "off" },
    }),
  wrap: (sql) => drizzle(sql, { schema }),
});

export type Db = typeof db;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;

/**
 * The report engine's own pool, opened the first time a report runs.
 *
 * Its own, so a dashboard of slow widgets waits on three connections and never
 * on the ten every page and write shares; those three are also how many report
 * queries one process runs at once. The limits travel in the startup packet,
 * so no query pays for a SET: Postgres stops any statement after five seconds,
 * refuses a write on these connections whatever the SQL says, and never JIT
 * compiles (see the pool above).
 */
export function reportsDb(): Db {
  return (globalForDb.__crmReportsDb ??= drizzle(
    postgres(env().DATABASE_URL, {
      max: 3,
      idle_timeout: 30,
      connect_timeout: 10,
      connection: {
        statement_timeout: 5000,
        default_transaction_read_only: true,
        application_name: "fennec-reports",
        jit: "off",
      },
    }),
    { schema },
  ));
}
