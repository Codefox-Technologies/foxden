import { sql } from "drizzle-orm";
import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { actorFromPrincipal, principalRowFrom, RECENT_AUTH_MS, teamIdsOf, type Actor } from "@/lib/access/actor";
import { newId } from "@/lib/ids";
import { recordSecurityEvent } from "@/lib/audit/security";
import { one, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { fenceClosed, MaintenanceError } from "@/lib/ops/fence";
import type { Id } from "@/lib/core/types";
import { claimInvitation } from "./invitations";
import { nameFromEmail } from "@/lib/principals/by-email";

export const SESSION_COOKIE = "sechura_session";
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 30 * DAY_MS;
const RENEW_BELOW_MS = 15 * DAY_MS;

export type SignInMethod = "google" | "magic_link" | "oidc" | "entra" | "password" | "codefox";

/** The raw token is the cookie value; only its sha256 is stored. */
export async function createSession(tx: Tx, principalId: Id, method: SignInMethod, meta: { ip?: string; userAgent?: string; codefoxSid?: string | null; authTime?: number } = {}): Promise<{ token: string; expiresAt: Date }> {
  // An Admin redirect may be silent: the last real sign-in is the time Admin vouches for, or none.
  const central = method === "codefox";
  const token = `ses_${newToken()}`;
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await tx.execute(sql`
    INSERT INTO session (id, principal_id, method, ip, user_agent, expires_at, codefox_sid, authed_at)
    VALUES (${sha256Hex(token)}, ${principalId}, ${method}, ${meta.ip ?? null}, ${meta.userAgent ?? null}, ${expiresAt.toISOString()}::timestamptz,
            ${central ? meta.codefoxSid ?? null : null}, ${central ? sql`LEAST(now(), to_timestamp(${meta.authTime ?? 0}))` : sql`now()`})`);
  await tx.execute(sql`UPDATE principal SET last_signed_in_at = now() WHERE id = ${principalId}`);
  await recordSecurityEvent(tx, { kind: "sign_in.succeeded", actorId: principalId, channel: "ui", subjectId: principalId, detail: { method }, meta });
  return { token, expiresAt };
}

/** Only active members and guests sign in here. Rolling renewal below 15 days left. */
export async function actorFromSessionToken(token: string): Promise<Actor | null> {
  if (!token.startsWith("ses_")) return null;
  if (!fenceClosed()) {
    try {
      return await withCommandTx((tx) => sessionActor(tx, token, true));
    } catch (e) {
      if (!(e instanceof MaintenanceError)) throw e;
    }
  }
  // Under the maintenance fence the session is looked up without its rolling renewal, which is a write.
  return withReadSnapshot((tx) => sessionActor(tx, token, false));
}

async function sessionActor(tx: Tx, token: string, renew: boolean): Promise<Actor | null> {
  const row = await one<Record<string, unknown>>(tx, sql`
    SELECT p.*, s.authed_at AS s_authed_at, s.expires_at AS s_expires_at, s.id AS s_id
    FROM session s JOIN principal p ON p.id = s.principal_id
    WHERE s.id = ${sha256Hex(token)} AND s.expires_at > now()`);
  if (!row) return null;
  const principal = principalRowFrom(row);
  if (principal.deactivatedAt || (principal.kind !== "member" && principal.kind !== "guest")) return null;
  const expires = toDate(row.s_expires_at)!;
  if (renew && expires.getTime() - Date.now() < RENEW_BELOW_MS)
    await tx.execute(sql`UPDATE session SET expires_at = ${new Date(Date.now() + SESSION_TTL_MS).toISOString()}::timestamptz WHERE id = ${row.s_id as string}`);
  const recentAuth = Date.now() - toDate(row.s_authed_at)!.getTime() < RECENT_AUTH_MS;
  return actorFromPrincipal(principal, await teamIdsOf(tx, principal.id), { channel: "ui", recentAuth });
}

export async function destroySession(token: string, meta: { ip?: string; userAgent?: string } = {}): Promise<void> {
  await withCommandTx(async (tx) => {
    const gone = await one<{ principal_id: Id }>(tx, sql`DELETE FROM session WHERE id = ${sha256Hex(token)} RETURNING principal_id`);
    if (gone) await recordSecurityEvent(tx, { kind: "session.signed_out", actorId: gone.principal_id, channel: "ui", subjectId: gone.principal_id, meta });
  });
}

/**
 * Null for anyone who may not sign in, and the caller says nothing that reveals which. A client principal
 * at the same address is invisible here.
 */
export async function canAdmitEmail(tx: Tx, email: string, allowedDomains: string[]): Promise<boolean> {
  const p = await one<{ kind: string; deactivated_at: unknown }>(tx, sql`
    SELECT p.kind, p.deactivated_at FROM principal p JOIN workspace w ON w.id = p.workspace_id
    WHERE p.email = ${email} AND p.kind <> 'client' ORDER BY w.created_at LIMIT 1`); // Never a client
  if (p) return !p.deactivated_at && (p.kind === "member" || p.kind === "guest");
  return allowedDomains.includes(email.split("@")[1] ?? "");
}

export async function admitByEmail(tx: Tx, input: { email: string; name: string | null; allowedDomains: string[] }): Promise<Id | null> {
  const email = input.email.trim().toLowerCase();
  const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (!ws) return null;
  const p = await one<{ id: Id; kind: string; deactivated_at: unknown }>(tx, sql`
    SELECT id, kind, deactivated_at FROM principal WHERE workspace_id = ${ws.id} AND email = ${email} AND kind <> 'client'`); // Never a client
  if (p) {
    if (p.deactivated_at || (p.kind !== "member" && p.kind !== "guest")) return null;
    // For somebody let in before names were made from addresses.
    await tx.execute(sql`UPDATE principal SET name = ${nameFromEmail(email)} WHERE id = ${p.id} AND name = ${email}`);
    return p.id;
  }
  const domain = email.split("@")[1] ?? "";
  if (!input.allowedDomains.includes(domain)) return null;
  // A direct door has no Admin identity, so the invitation presets nothing: `member`, and it is spent with
  // the insert.
  await claimInvitation(tx, email, null);
  const role = "member";
  const id = newId();
  await tx.execute(sql`
    INSERT INTO principal (id, workspace_id, kind, role, email, name)
    VALUES (${id}, ${ws.id}, 'member', ${role}, ${email}, ${input.name?.trim() || nameFromEmail(email)})`);
  // As createPrincipal records its people.
  await recordSecurityEvent(tx, { kind: "principal.created", actorId: id, channel: "ui", workspaceId: ws.id, subjectId: id, detail: { kind: "member", role, via: "allowed_domain" } });
  return id;
}
