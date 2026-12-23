import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { lazyPgClient, type TxOf } from "@codefox/shared/db/client.ts";
import { env } from "@/lib/config/env";
import * as schema from "./schema";

/**
 * Opened on first use rather than at import, so `next build` needs no database and no environment. Kept on
 * `globalThis` so Next's dev hot reload cannot leak connections.
 */
const pool = lazyPgClient({
  name: "growth",
  connect: () => postgres(env().DATABASE_URL, { max: 10, idle_timeout: 30, connect_timeout: 10, onnotice: () => {} }),
  wrap: (sql) => drizzle(sql, { schema }),
});

export function getDb() {
  return pool.get().db;
}

export function pgClient() {
  return pool.get().sql;
}

export const closeDb = pool.closeDb;

export type Db = ReturnType<typeof getDb>;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;
