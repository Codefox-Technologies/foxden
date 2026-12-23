/**
 * Each `?` becomes a bound value, so a notice is written in the caller's transaction. The one file of the inbox
 * that imports drizzle-orm.
 */
import { sql, type SQL } from "drizzle-orm";
import type { InboxRunner } from "./inbox-sql.ts";

interface Executes {
  execute: (query: SQL) => PromiseLike<unknown>;
}

export function drizzleRunner(db: Executes): InboxRunner {
  return async (text, values) => {
    const parts = text.split("?");
    if (parts.length - 1 !== values.length) throw new Error("inbox: placeholder count does not match values");
    const chunks: SQL[] = [];
    parts.forEach((part, i) => {
      chunks.push(sql.raw(part));
      if (i < values.length) chunks.push(sql`${values[i]}`);
    });
    const result = (await db.execute(sql.join(chunks))) as unknown;
    // postgres-js answers the rows; node-postgres answers { rows }.
    const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? []);
    return rows as Array<Record<string, unknown>>;
  };
}
