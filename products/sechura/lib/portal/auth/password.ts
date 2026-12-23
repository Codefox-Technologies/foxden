import { sql } from "drizzle-orm";
import { assertPasswordPolicy, hashPassword, verifyPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { clientPrincipalsByEmail } from "@/lib/principals/by-email";
import { normalizeAddress } from "@/lib/principals/mailbox";
import type { PortalActor } from "../contract";
import type { PortalOrigin } from "./request";
import { createPortalSession, PORTAL_RECENT_AUTH_MS, portalSessionAuthedAt } from "./session";
import { portalSettings } from "./settings";

/**
 * Off until an admin allows it. The lockout is held on the credential row under a row lock: 5 wrong
 * passwords lock it for 15 minutes.
 * Every refusal costs at least one argon2 hash and answers the same.
 * Never a staff credential, and the break-glass password is never a portal one. An address in two accounts
 * is two identities, and may not reuse one password across them, so a password names one identity.
 */
export const PORTAL_MAX_FAILURES = 5;
export const PORTAL_LOCKOUT_MS = 15 * 60 * 1000;

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

export async function signInPortalWithPassword(
  emailRaw: string, password: string, origin: PortalOrigin, meta: { ip?: string; userAgent?: string } = {}, now: Date = new Date(),
): Promise<{ ok: true; principalId: Id; session: { token: string; expiresAt: Date } } | { ok: false }> {
  const email = normalizeAddress(emailRaw);
  return withCommandTx(async (tx) => {
    const settings = await portalSettings(tx, origin.workspaceId, { lock: true }); // A session is issued on it
    const ids = email && settings.enabled && settings.passwordAllowed
      ? (await clientPrincipalsByEmail(tx, origin.workspaceId, email)).filter((c) => c.active && !c.accountArchived).map((c) => c.id)
      : [];
    const creds = ids.length ? await rows<{ principal_id: Id; password_hash: string; failed_attempts: number; locked_until: unknown }>(tx, sql`
      SELECT principal_id, password_hash, failed_attempts, locked_until FROM portal_password
      WHERE principal_id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
      ORDER BY principal_id FOR UPDATE`) : [];
    const open = creds.filter((c) => !(c.locked_until && new Date(c.locked_until as string | Date) > now));
    if (!open.length) {
      await verifyUserPassword(null, password); // Burn a hash: no timing oracle
      return { ok: false };
    }
    for (const c of open) {
      if (await verifyPassword(c.password_hash, password)) {
        await tx.execute(sql`UPDATE portal_password SET failed_attempts = 0, locked_until = NULL WHERE principal_id = ${c.principal_id}`);
        const session = await createPortalSession(tx, { principalId: c.principal_id, method: "password", hostId: origin.hostId, ...meta });
        return { ok: true, principalId: c.principal_id, session };
      }
    }
    for (const c of open) {
      // A lapsed lock starts a fresh count.
      const failures = (c.locked_until ? 0 : c.failed_attempts) + 1;
      const lock = failures >= PORTAL_MAX_FAILURES;
      await tx.execute(sql`
        UPDATE portal_password SET failed_attempts = ${lock ? 0 : failures},
          locked_until = ${lock ? new Date(now.getTime() + PORTAL_LOCKOUT_MS).toISOString() : null}::timestamptz
        WHERE principal_id = ${c.principal_id}`);
    }
    return { ok: false };
  });
}

/** The signed-in client's own; needs passwords allowed and a sign-in within the hour. */
export async function setPortalPassword(tx: Tx, actor: PortalActor, password: string): Promise<void> {
  const settings = await portalSettings(tx, actor.workspaceId, { lock: true }); // Turning passwords off waits for this save
  if (!settings.enabled || !settings.passwordAllowed) throw invalid("Passwords aren't available on this portal.", { reason: "passwords_off" });
  const authedAt = actor.sessionId ? await portalSessionAuthedAt(tx, actor.sessionId) : null;
  if (!authedAt || Date.now() - authedAt.getTime() > PORTAL_RECENT_AUTH_MS)
    throw new DomainError("reauth_required", "Sign in again with a link, then set your password.");
  try {
    assertPasswordPolicy(password);
  } catch (e) {
    throw invalid((e as Error).message, { field: "password" });
  }
  // A password names one identity: refuse one this address's other identities already use. The first save
  // has no credential row to lock, so order saves by mailbox before reading siblings.
  const mailbox = `sechura_portal_password:${actor.workspaceId}:${normalizeAddress(actor.email)}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${mailbox}, 0))`);
  const siblings = await rows<{ password_hash: string }>(tx, sql`
    SELECT pw.password_hash FROM portal_password pw
    WHERE pw.principal_id IN (${sql.join((await clientPrincipalsByEmail(tx, actor.workspaceId, actor.email))
      .filter((c) => c.id !== actor.principalId).map((c) => sql`${c.id}::uuid`).concat(sql`NULL::uuid`), sql`, `)})`);
  for (const s of siblings) {
    if (await verifyPassword(s.password_hash, password)) throw invalid("Choose a password you don't use for your other account here.", { field: "password" });
  }
  const hash = await hashPassword(password);
  await tx.execute(sql`
    INSERT INTO portal_password (principal_id, password_hash) VALUES (${actor.principalId}, ${hash})
    ON CONFLICT (principal_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, failed_attempts = 0, locked_until = NULL, updated_at = now()`);
}

export async function clearPortalPassword(tx: Tx, actor: PortalActor): Promise<void> {
  await tx.execute(sql`DELETE FROM portal_password WHERE principal_id = ${actor.principalId}`);
}

export async function hasPortalPassword(tx: Tx, principalId: Id): Promise<boolean> {
  return !!(await one(tx, sql`SELECT 1 FROM portal_password WHERE principal_id = ${principalId}`));
}
