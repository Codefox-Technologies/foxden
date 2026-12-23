import { sql } from "drizzle-orm";
import { assertPasswordPolicy, hashPassword, verifyPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, withCommandTx, type Tx } from "@/lib/db/tx";
import { recordSecurityEvent } from "@/lib/audit/security";

/**
 * The break-glass password. Only an active admin member holds or uses one; a demoted admin's credential is
 * inert.
 * The failure count lives on the row, under a row lock, so parallel guesses can't overshoot the limit.
 * Every refusal spends one argon2 hash and answers the same way, so the form reveals neither who is an
 * admin nor a lock.
 */
export const MAX_FAILURES = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

/** A refusal names the credential's holder for the audit log only, never the page. */
export type PasswordSignIn = { ok: true; principalId: Id } | { ok: false; locked: boolean; principalId: Id | null };

export async function signInWithPassword(emailRaw: string, password: string, now: Date = new Date()): Promise<PasswordSignIn> {
  const email = emailRaw.trim().toLowerCase();
  return withCommandTx(async (tx) => {
    const row = await one<{ principal_id: Id; password_hash: string; failed_attempts: number; locked_until: unknown }>(tx, sql`
      SELECT c.principal_id, c.password_hash, c.failed_attempts, c.locked_until
      FROM password_credential c JOIN principal p ON p.id = c.principal_id JOIN workspace w ON w.id = p.workspace_id
      WHERE p.email = ${email} AND p.kind = 'member' AND p.role = 'admin' AND p.deactivated_at IS NULL
      ORDER BY w.created_at LIMIT 1
      FOR UPDATE OF c`);
    if (!row) {
      await verifyUserPassword(null, password); // burn a hash: no timing oracle
      return { ok: false, locked: false, principalId: null };
    }
    const lockedUntil = row.locked_until ? new Date(row.locked_until as string | Date) : null;
    if (lockedUntil && lockedUntil > now) {
      await verifyUserPassword(null, password);
      return { ok: false, locked: true, principalId: row.principal_id };
    }
    if (await verifyPassword(row.password_hash, password)) {
      await tx.execute(sql`UPDATE password_credential SET failed_attempts = 0, locked_until = NULL WHERE principal_id = ${row.principal_id}`);
      return { ok: true, principalId: row.principal_id };
    }
    // A lapsed lock starts a fresh count.
    const failures = (lockedUntil ? 0 : row.failed_attempts) + 1;
    const lock = failures >= MAX_FAILURES;
    await tx.execute(sql`
      UPDATE password_credential
      SET failed_attempts = ${lock ? 0 : failures},
          locked_until = ${lock ? new Date(now.getTime() + LOCKOUT_MS).toISOString() : null}::timestamptz
      WHERE principal_id = ${row.principal_id}`);
    return { ok: false, locked: lock, principalId: row.principal_id };
  });
}

async function storeCredential(tx: Tx, principalId: Id, password: string): Promise<void> {
  assertPasswordPolicyAsDomain(password);
  const hash = await hashPassword(password);
  await tx.execute(sql`
    INSERT INTO password_credential (principal_id, password_hash) VALUES (${principalId}, ${hash})
    ON CONFLICT (principal_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, failed_attempts = 0, locked_until = NULL, updated_at = now()`);
}

function assertPasswordPolicyAsDomain(password: string): void {
  try {
    assertPasswordPolicy(password);
  } catch (e) {
    throw new DomainError("validation", (e as Error).message, { field: "password" });
  }
}

/** Needs ui, admin and a recent sign-in. */
export async function setOwnBreakGlassPassword(tx: Tx, actor: Actor, password: string): Promise<void> {
  requireUiApproval(actor);
  await storeCredential(tx, actor.principal.id, password);
  await recordSecurityEvent(tx, { kind: "break_glass.set", actor, subjectId: actor.principal.id });
}

export async function clearOwnBreakGlassPassword(tx: Tx, actor: Actor): Promise<void> {
  requireUiApproval(actor);
  const gone = await one(tx, sql`DELETE FROM password_credential WHERE principal_id = ${actor.principal.id} RETURNING 1`);
  if (gone) await recordSecurityEvent(tx, { kind: "break_glass.cleared", actor, subjectId: actor.principal.id });
}

export async function hasBreakGlassPassword(tx: Tx, principalId: Id): Promise<boolean> {
  return !!(await one(tx, sql`SELECT 1 FROM password_credential WHERE principal_id = ${principalId}`));
}

/**
 * For an operator with shell access. The address must already be an active admin member: never creates or
 * promotes anyone.
 */
export async function setBreakGlassPasswordByOperator(tx: Tx, emailRaw: string, password: string): Promise<Id> {
  const email = emailRaw.trim().toLowerCase();
  const p = await one<{ id: Id }>(tx, sql`
    SELECT p.id FROM principal p JOIN workspace w ON w.id = p.workspace_id
    WHERE p.email = ${email} AND p.kind = 'member' AND p.role = 'admin' AND p.deactivated_at IS NULL
    ORDER BY w.created_at LIMIT 1`);
  if (!p) throw new DomainError("validation", "That address isn't an active admin.", { field: "email" });
  await storeCredential(tx, p.id, password);
  await recordSecurityEvent(tx, { kind: "break_glass.set", channel: "operator", subjectId: p.id });
  return p.id;
}
