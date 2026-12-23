import { sql } from "drizzle-orm";
import { newSessionToken, renewedExpiry, sessionDigest, sessionExpiry, type SessionPolicy } from "@codefox/shared/auth/db-session.ts";
import { SESSION_COOKIE_HORIZON_MS } from "@codefox/shared/auth/session-cookie.ts";
import type { Id } from "@/lib/core/types";
import { one, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { fenceClosed, MaintenanceError } from "@/lib/ops/fence";
import type { PortalActor } from "../contract";
import { isSecureOrigin, type PortalOrigin } from "./request";

/**
 * Kept apart from the staff session at every layer, so neither credential can stand in for the other: its
 * own table and token prefix (`pss_`; staff is `ses_`); its own cookie (`sechura_portal`, Path=/portal,
 * host-only, HttpOnly, Lax), never sent to a staff path; bound to the host it was minted on and to the
 * client's one account, and answering only while the client, the account and the portal are live.
 */
export const PORTAL_COOKIE = "sechura_portal";
export const PORTAL_PATH = "/portal";
const PREFIX = "pss_";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Shorter than staff's 30 days. */
export const PORTAL_SESSION_POLICY: SessionPolicy = { ttlMs: 14 * DAY_MS, renewBelowMs: 7 * DAY_MS };
/** Setting a password needs a sign-in this recent. */
export const PORTAL_RECENT_AUTH_MS = 60 * 60 * 1000;

export type PortalSignInMethod = "magic_link" | "password";

/** For an active client of a live account; the raw token is the cookie value. */
export async function createPortalSession(
  tx: Tx, input: { principalId: Id; method: PortalSignInMethod; hostId: Id | null; ip?: string; userAgent?: string },
): Promise<{ token: string; expiresAt: Date }> {
  const p = await one<{ workspace_id: Id; account: Id }>(tx, sql`
    SELECT p.workspace_id, p.client_account_id AS account FROM principal p JOIN client_account a ON a.id = p.client_account_id
    WHERE p.id = ${input.principalId} AND p.kind = 'client' AND p.deactivated_at IS NULL AND a.archived_at IS NULL`);
  if (!p) throw new Error("only an active client of a live account has a portal session");
  const token = newSessionToken(PREFIX);
  const expiresAt = sessionExpiry(new Date(), PORTAL_SESSION_POLICY);
  await tx.execute(sql`
    INSERT INTO portal_session (id, workspace_id, principal_id, client_account_id, method, host_id, ip, user_agent, expires_at)
    VALUES (${sessionDigest(token)}, ${p.workspace_id}, ${input.principalId}, ${p.account}, ${input.method}, ${input.hostId},
            ${input.ip ?? null}, ${input.userAgent ?? null}, ${expiresAt.toISOString()}::timestamptz)`);
  return { token, expiresAt };
}

/** On this portal origin, or null. */
export async function portalActorFromToken(token: string, origin: PortalOrigin): Promise<PortalActor | null> {
  if (!token.startsWith(PREFIX)) return null;
  if (!fenceClosed()) {
    try {
      return await withCommandTx((tx) => sessionActor(tx, token, origin, true));
    } catch (e) {
      if (!(e instanceof MaintenanceError)) throw e;
    }
  }
  // Under the maintenance fence a client can still read: no rolling renewal (a write).
  return withReadSnapshot((tx) => sessionActor(tx, token, origin, false));
}

async function sessionActor(tx: Tx, token: string, origin: PortalOrigin, renew: boolean): Promise<PortalActor | null> {
  const r = await one<Record<string, unknown>>(tx, sql`
    SELECT s.id AS s_id, s.expires_at, s.host_id, s.workspace_id, s.client_account_id,
           p.id, p.name, p.email, p.kind, p.deactivated_at, p.client_account_id AS p_account
    FROM portal_session s
    JOIN principal p ON p.id = s.principal_id
    JOIN client_account a ON a.id = s.client_account_id AND a.archived_at IS NULL
    JOIN portal_settings ps ON ps.workspace_id = s.workspace_id AND ps.enabled
    WHERE s.id = ${sessionDigest(token)} AND s.expires_at > now()`);
  if (!r) return null;
  if (r.kind !== "client" || r.deactivated_at || r.p_account !== r.client_account_id) return null;
  if (r.workspace_id !== origin.workspaceId || (r.host_id ?? null) !== origin.hostId) return null;
  const next = renew ? renewedExpiry(toDate(r.expires_at)!, new Date(), PORTAL_SESSION_POLICY) : null;
  if (next) await tx.execute(sql`UPDATE portal_session SET expires_at = ${next.toISOString()}::timestamptz WHERE id = ${r.s_id as string}`);
  return {
    kind: "portal", workspaceId: r.workspace_id as Id, principalId: r.id as Id, clientAccountId: r.client_account_id as Id,
    name: r.name as string, email: r.email as string, sessionId: r.s_id as string,
  };
}

/** Null: no such session. */
export async function portalSessionAuthedAt(tx: Tx, sessionId: string): Promise<Date | null> {
  return toDate((await one<{ at: unknown }>(tx, sql`SELECT authed_at AS at FROM portal_session WHERE id = ${sessionId}`))?.at);
}

export async function destroyPortalSession(token: string): Promise<void> {
  if (!token.startsWith(PREFIX)) return;
  await withCommandTx((tx) => tx.execute(sql`DELETE FROM portal_session WHERE id = ${sessionDigest(token)}`));
}

const attrs = (o: PortalOrigin) => `Path=${PORTAL_PATH}; HttpOnly; SameSite=Lax${isSecureOrigin(o) ? "; Secure" : ""}`;

export function portalCookie(token: string, origin: PortalOrigin): string {
  return `${PORTAL_COOKIE}=${token}; ${attrs(origin)}; Expires=${new Date(Date.now() + SESSION_COOKIE_HORIZON_MS).toUTCString()}`;
}

export function clearedPortalCookie(origin: PortalOrigin): string {
  return `${PORTAL_COOKIE}=; ${attrs(origin)}; Max-Age=0`;
}

/** The portal cookie's value from a Cookie header, or null. */
export function readPortalCookie(cookieHeader: string | null): string | null {
  for (const part of cookieHeader?.split(";") ?? []) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === PORTAL_COOKIE) return part.slice(i + 1).trim() || null;
  }
  return null;
}
