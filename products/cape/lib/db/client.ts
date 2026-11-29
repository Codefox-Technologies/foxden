import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createPgClient, type TxOf } from "@codefox/shared/db/client.ts";
import { env } from "@/lib/config/env";
import * as schema from "./schema";

/**
 * Single connection pool per process. `globalThis` caching (`__capeSql`) survives
 * Next.js dev-mode hot reloads without leaking connections.
 */
export const { sql, db, closeDb } = createPgClient({
  name: "cape",
  connect: () => postgres(env().DATABASE_URL, {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 10,
    // No JIT (stage 4d). Postgres compiles any query its planner costs over 100 000, and the year report's day-or-slot
    // union is costed that high though it runs in ~60 ms: compiling it took ~675 ms of a 733 ms read at BPO scale.
    // Cape's queries are short; none gains from compiling.
    connection: { jit: "off" },
  }),
  wrap: sql => drizzle(sql, { schema }),
});

export type Db = typeof db;
export type Tx = TxOf<Db>;
export type DbOrTx = Db | Tx;
