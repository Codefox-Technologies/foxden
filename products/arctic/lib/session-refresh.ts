import "server-only";
import type { JWT } from "next-auth/jwt";
import { decideAccess } from "./access";
import { getDb } from "./db";
import { getUserByEmail } from "./tenancy";

/**
 * Runs on every sign-in and session read, and ends a live session by returning null: the console's revocation,
 * the org's deactivation, a password change since the sign-in, or a suite sign-out that listed its `sid`.
 */
export async function refreshSessionToken(token: JWT, opts: { signingIn: boolean; now?: number }): Promise<JWT | null> {
  // Only on the sign-in itself, never on a refresh: a suite sign-out or a password change is compared with it.
  if (opts.signingIn) token.authedAt = opts.now ?? Date.now();
  if (!token.email) return token;
  const u = await getUserByEmail(token.email);
  if (!u) return token;
  token.userId = u.id;
  token.orgId = u.orgId;
  token.role = u.role;

  // JWTs live 30 days, so without this a revoked person keeps their session for a month. Refuses nobody until
  // ACCESS_ENFORCEMENT=enforce.
  const decision = await decideAccess(u.id);
  if (decision.wouldDeny) console.warn(`[access] would deny ${u.id}: ${decision.reason}`);
  if (!decision.allow) return null;

  // Not gated by ACCESS_ENFORCEMENT: all three are explicit acts.
  const sid = typeof token.codefoxSid === "string" && token.codefoxSid ? token.codefoxSid : null;
  const standing = await sessionStanding(u.id, sid);
  if (standing.deactivated) return null;
  if (standing.suiteSignedOut) return null;
  if (sessionPredatesCredentials(token.authedAt, standing.credentialsChangedAt)) return null;
  return token;
}

/** One indexed read. A session with no `sid` is never touched by a suite sign-out. */
async function sessionStanding(
  userId: string,
  sid: string | null,
): Promise<{ deactivated: boolean; credentialsChangedAt: string | null; suiteSignedOut: boolean }> {
  const db = getDb();
  if (!db) return { deactivated: false, credentialsChangedAt: null, suiteSignedOut: false };
  const [row] = await db<{ deactivated_at: string | null; password_set_at: string | null }[]>`
    select deactivated_at, password_set_at from users where id = ${userId} limit 1`;
  // Only a Codefox session reads the signed-out list, so a database without the table still signs people in.
  const suiteSignedOut = sid
    ? (await db`select 1 from codefox_signed_out where sid = ${sid} limit 1`).length > 0
    : false;
  return {
    deactivated: Boolean(row?.deactivated_at),
    credentialsChangedAt: row?.password_set_at ?? null,
    suiteSignedOut,
  };
}

/**
 * No `authedAt` counts as older than any change: failing closed costs one sign-in, failing open would keep a
 * stolen session alive.
 */
export function sessionPredatesCredentials(authedAt: unknown, credentialsChangedAt: string | null): boolean {
  if (!credentialsChangedAt) return false;
  const changed = Date.parse(credentialsChangedAt);
  if (!Number.isFinite(changed)) return false;
  if (typeof authedAt !== "number" || !Number.isFinite(authedAt)) return true;
  return authedAt < changed;
}
