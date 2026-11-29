/**
 * First-boot admin creation, for a product whose storage is Postgres + Drizzle.
 *
 * **Why this is here and not written twice.** Corsac and Pampas carried the
 * same statement pair — an advisory lock, then an `INSERT … SELECT … WHERE NOT
 * EXISTS` — and the reason the lock is there is subtle enough that a
 * paraphrase of it is a security regression: a bare `INSERT … WHERE NOT
 * EXISTS` still races at statement granularity (two overlapping statements can
 * both snapshot an empty table before either commits), so two concurrent first
 * boots can each create an administrator. Serializing contenders on a
 * transaction-scoped advisory lock makes the loser block until the winner has
 * committed, so its guard sees the winner's row and the insert produces
 * nothing.
 *
 * **The table stays in the product** (`AGENTS.md`: ports, never tables). It
 * arrives as an argument and is only ever interpolated into the statement —
 * the same seam `jobs/outbox.ts` and `mcp/audit-rail.ts` use.
 *
 * The caller hashes the password BEFORE calling: argon2's ~300ms cost must sit
 * outside the guarded section, or concurrent first boots hold the lock for the
 * length of a hash.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";

/**
 * Whether `given` opens the password first boot (`/setup?token=…`). With a
 * setup token configured (`want`), only the same string, compared in constant
 * time over SHA-256 digests so neither the length nor a prefix leaks. Without
 * one, anything does on a dev box or in a test, and nothing does in
 * production: an operator who forgot the line, or a restore that emptied
 * `users`, must not leave the first admin to whoever posts first. Cape,
 * Corsac, Pampas and Library each wrote this function, word for word; each
 * keeps only the name of its variable (`CAPE_SETUP_TOKEN`, ...).
 */
export function setupTokenOk(given: unknown, want: string | undefined, nodeEnv: string | undefined): boolean {
  if (!want) return nodeEnv !== "production";
  if (typeof given !== "string" || !given) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(given), digest(want));
}

/** Production with no setup token: the password first boot cannot open at all, so `/setup` says how to give it one. */
export function setupTokenMissing(want: string | undefined, nodeEnv: string | undefined): boolean {
  return !want && nodeEnv === "production";
}

/** App-wide advisory lock key for first-boot admin creation. */
export const FIRST_ADMIN_LOCK_KEY = 874_233_901;

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The transaction seam this file drives, with the table and driver types
 * erased (see `jobs/outbox.ts`): a product's `db` is a fully generic
 * `PostgresJsDatabase` over its own schema, and this package must not name it.
 * Method syntax, not a property, so a product's narrower `execute` is
 * assignable.
 */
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
 * Inserts the first user as `admin`, or resolves `undefined` when the instance
 * already has users. Returns the inserted row with the column aliases Drizzle's
 * own mapping uses, so the caller may treat it as its own `User`.
 */
export async function insertFirstAdmin<Row>(
  db: AnyDb,
  usersTable: unknown,
  row: FirstAdminRow,
  opts: {
    lockKey?: number;
    /**
     * The table has a `kind` column, and only a `person` closes first boot. A
     * product that provisions agents before anybody has signed in (Codefox
     * Admin sends them) would otherwise find registration closed by a row that
     * can never register. Default off: the guard is "no user at all".
     */
    personsOnly?: boolean;
  } = {},
): Promise<Row | undefined> {
  const lockKey = opts.lockKey ?? FIRST_ADMIN_LOCK_KEY;
  return db.transaction(async (tx: AnyTx) => {
    // Serialize contenders first: the loser blocks here and its guard then
    // sees the winner's committed row. See the header — this is not a tidy-up.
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
