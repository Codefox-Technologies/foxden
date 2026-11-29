import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createPgClient, type TxOf } from "@codefox/shared/db/client";
import { env } from "@/lib/config/env";
import * as schema from "./schema";

/**
 * Single connection pool per process, pinned to `globalThis.__pampasSql` so
 * Next.js dev-mode hot reloads do not leak connections.
 */
const client = createPgClient({
  name: "pampas",
  connect: () => postgres(env().DATABASE_URL, { max: 10, idle_timeout: 30, connect_timeout: 10 }),
  wrap: (sql) => drizzle(sql, { schema }),
});

export const sql = client.sql;

export const db = client.db;

/** Ends the pool: a script's last line or a test file's teardown. */
export const closeDb = client.closeDb;

export type Db = typeof db;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;
