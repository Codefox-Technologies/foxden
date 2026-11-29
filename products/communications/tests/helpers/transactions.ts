import { PgDialect } from "drizzle-orm/pg-core";
import type { Database } from "@/lib/db/client";

// Intercept statements on the real transaction; all writes still use PostgreSQL.
export function afterTransactionStatement(
  db: Database,
  after: (statement: string, transaction: Database) => Promise<void>,
): Database {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== "transaction") return Reflect.get(target, property, receiver);
      return (callback: (transaction: Database) => Promise<unknown>) => target.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        const intercepted = new Proxy(tx, {
          get(inner, key, innerReceiver) {
            if (key !== "execute") return Reflect.get(inner, key, innerReceiver);
            return async (query: Parameters<Database["execute"]>[0]) => {
              const result = await inner.execute(query);
              const statement = typeof query === "string" ? query : new PgDialect().sqlToQuery(query.getSQL()).sql;
              await after(statement, tx);
              return result;
            };
          },
        });
        return callback(intercepted);
      });
    },
  });
}
