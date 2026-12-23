import { sql, type SQL } from "drizzle-orm";
import type { Id } from "@/lib/core/types";

/**
 * A board with a client exists for that account alone; one without, for every client. The one rule, as a
 * yes/no and as SQL; the database holds it too (0097's policies). No imports beyond SQL: portal pages
 * reach this file.
 */
export const boardOpenTo = (client: Id | null | undefined, account: Id | null): boolean => !client || client === account;

/** `<alias>` is `board` or `portal_board`. */
export const boardOpenToSql = (alias: string, account: Id): SQL =>
  sql`(${sql.identifier(alias)}.client_account_id IS NULL OR ${sql.identifier(alias)}.client_account_id = ${account}::uuid)`;
