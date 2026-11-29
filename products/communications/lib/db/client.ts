import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createPgClient, type PgClient } from "@codefox/shared/db/client.ts";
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

export function getDatabase(): Database {
  return (singleton ??= createPgClient({
    name: "communications",
    connect: () => connect(config().DATABASE_URL),
    wrap: (sql) => drizzle(sql, { schema }),
  })).db;
}
