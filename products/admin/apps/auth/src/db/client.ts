import { createPgClient, type TxOf, poolMax } from "@codefox/shared/db/client.ts";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/config/env";
import * as schema from "./schema";

/** Pinned to `globalThis.__authSql` so dev-mode hot reloads do not leak connections. */
export const { sql, db } = createPgClient({
  name: "auth",
  connect: () =>
    postgres(env().DATABASE_URL, {
      max: poolMax(10),
      idle_timeout: 30,
      connect_timeout: 10,
    }),
  wrap: (sql) => drizzle(sql, { schema }),
});

export type Db = typeof db;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;
