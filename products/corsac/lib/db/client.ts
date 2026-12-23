import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createPgClient, type TxOf, poolMax } from "@codefox/shared/db/client";
import { env } from "@/lib/config/env";
import * as schema from "./schema";

/** One pool per process, on `globalThis` so hot reloads in development cannot leak connections. */
export const { sql, db } = createPgClient({
  name: "corsac",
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
