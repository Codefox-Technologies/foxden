/**
 * The advisory lock is not optional: a bare `INSERT … WHERE NOT EXISTS` races, so two concurrent first boots could
 * each create an administrator. With it the loser blocks until the winner commits and then sees its row.
 * Hash the password BEFORE calling: argon2 takes about 300ms, and must not run while the lock is held.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";

/**
 * Compared in constant time over SHA-256 digests, so neither length nor prefix leaks. With no token configured,
 * anything opens it in dev or a test and nothing does in production: a forgotten line or a restore that emptied
 * `users` must not leave the first admin to whoever posts first.
 */
export function setupTokenOk(given: unknown, want: string | undefined, nodeEnv: string | undefined): boolean {
  if (!want) return nodeEnv !== "production";
  if (typeof given !== "string" || !given) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(given), digest(want));
}

/** Production with no setup token: the password first boot cannot open, and `/setup` says how to give it one. */
export function setupTokenMissing(want: string | undefined, nodeEnv: string | undefined): boolean {
  return !want && nodeEnv === "production";
}

/** App-wide advisory lock key for first-boot admin creation. */
export const FIRST_ADMIN_LOCK_KEY = 874_233_901;

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Method syntax, not a property, so a product's narrower `execute` is assignable. */
export interface AnyTx {
  execute(query: any): Promise<any>;
}
export interface AnyDb {
  transaction(fn: (tx: any) => Promise<any>, ...rest: any[]): Promise<any>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface FirstAdminRow {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
}

/**
 * Resolves `undefined` when the instance already has users. The row carries Drizzle's own column aliases, so the
 * caller may treat it as its `User`.
 */
export async function insertFirstAdmin<Row>(
  db: AnyDb,
  usersTable: unknown,
  row: FirstAdminRow,
  opts: {
    lockKey?: number;
    /**
     * The table has a `kind` column, and only a `person` closes first boot. For a product whose agents may arrive
     * before anybody has signed in. Default off: "no user at all".
     */
    personsOnly?: boolean;
  } = {},
): Promise<Row | undefined> {
  const lockKey = opts.lockKey ?? FIRST_ADMIN_LOCK_KEY;
  return db.transaction(async (tx: AnyTx) => {
    // The loser blocks here, and its guard then sees the winner's committed row.
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey})`);
    const rows = (await (opts.personsOnly
      ? tx.execute(sql`
      insert into ${usersTable} (id, email, name, password_hash, role)
      select ${row.id}, ${row.email}, ${row.name}, ${row.passwordHash}, 'admin'
      where not exists (select 1 from ${usersTable} where kind = 'person')
      returning id, email, name, password_hash as "passwordHash", role, created_at as "createdAt"
    `)
      : tx.execute(sql`
      insert into ${usersTable} (id, email, name, password_hash, role)
      select ${row.id}, ${row.email}, ${row.name}, ${row.passwordHash}, 'admin'
      where not exists (select 1 from ${usersTable})
      returning id, email, name, password_hash as "passwordHash", role, created_at as "createdAt"
    `))) as unknown as Array<Row> | undefined;
    return rows?.[0];
  });
}
