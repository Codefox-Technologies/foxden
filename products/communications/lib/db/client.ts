import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createPgClient, type PgClient, poolMax } from "@codefox/shared/db/client.ts";
import { config } from "@/lib/config";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;

function connect(url: string, max = 10) {
  return postgres(url, { max, idle_timeout: 30, connect_timeout: 10 });
}

export function createDatabase(url: string, max = 10): { db: Database; close(): Promise<void> } {
  const client = connect(url, max);
  return {
    db: drizzle(client, { schema }),
    close: () => client.end(),
  };
}

let singleton: PgClient<postgres.Sql, Database> | undefined;

function client(): PgClient<postgres.Sql, Database> {
  return (singleton ??= createPgClient({
    name: "communications",
    connect: () => connect(config().DATABASE_URL, poolMax(10)),
    wrap: (sql) => drizzle(sql, { schema }),
  }));
}

export const getDatabase = (): Database => client().db;

/** The same pool as postgres.js, for a query the shared package brings (`lib/access/feed.ts`). */
export const getSql = (): postgres.Sql => client().sql;
