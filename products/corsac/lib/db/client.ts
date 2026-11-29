import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createPgClient, type TxOf } from "@codefox/shared/db/client";
import { env } from "@/lib/config/env";
import * as schema from "./schema";

/**
 * Single connection pool per process, pinned to `globalThis.__corsacSql` so
 * Next.js dev-mode hot reloads cannot leak connections.
 */
export const { sql, db, closeDb } = createPgClient({
  name: "corsac",
  connect: () =>
    postgres(env().DATABASE_URL, {
      max: 10,
      idle_timeout: 30,
      connect_timeout: 10,
    }),
  wrap: (sql) => drizzle(sql, { schema }),
});

export type Db = typeof db;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;
