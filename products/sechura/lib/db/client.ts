import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/lib/config/env";

/**
 * Created on first use, so pure modules that import the transaction helpers load without a database;
 * `globalThis` survives Next dev hot reloads. Per-type record tables are dynamic, so queries use drizzle's
 * `sql` template, not a static schema.
 */
const g = globalThis as unknown as { __workSql?: ReturnType<typeof postgres>; __workDb?: ReturnType<typeof drizzle> };

export function pgClient(): ReturnType<typeof postgres> {
  return (g.__workSql ??= postgres(env().DATABASE_URL, { max: 10, idle_timeout: 30, connect_timeout: 10, onnotice: () => {} }));
}

export function getDb() {
  return (g.__workDb ??= drizzle(pgClient()));
}

export type Db = ReturnType<typeof getDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
