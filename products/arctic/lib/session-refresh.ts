import "server-only";
import type { JWT } from "next-auth/jwt";
import { decideAccess } from "./access";
import { getDb } from "./db";
import { getUserByEmail } from "./tenancy";

/**
 * The legacy implementation's `jwt` callback (`auth.ts`), out here so it can
 * be tested against a real database. It runs on every sign-in and every
 * session read, and is where a live session is ended:
 *
 *  - the console's revocation (`decideAccess`),
 *  - the org's own deactivation of the person,
 *  - a password change (reset link, CLI reset): every session that signed in
 *    before `users.password_set_at` is refused, so a reset signs the person out
 *    everywhere (including whoever held the old password),
 *  - a suite sign-out: a Codefox session whose `sid` Admin's back channel
 *    listed in `codefox_signed_out`.
 *
 * Returning null destroys the session.
 */
export async function refreshSessionToken(token: JWT, opts: { signingIn: boolean; now?: number }): Promise<JWT | null> {
  // When this session signed in, so a suite-wide sign-out broadcast after it
  // ends it (lib/suite.ts), and so does a password change. Set only on the
  // sign-in itself, never on a refresh.
  if (opts.signingIn) token.authedAt = opts.now ?? Date.now();
  if (!token.email) return token;
  const u = await getUserByEmail(token.email);
  if (!u) return token;
  token.userId = u.id;
  token.orgId = u.orgId;
  token.role = u.role;

  // The console's revoke button, enforced. Arctic's JWTs live 30 days, so
  // without a check on every token refresh a revoked person keeps their
  // session for a month. `decideAccess` is `off` when no console is configured
  // and `shadow` by default, so this denies nobody until an operator sets
  // ACCESS_ENFORCEMENT=enforce.
  const decision = await decideAccess(u.id);
  if (decision.wouldDeny) console.warn(`[access] would deny ${u.id}: ${decision.reason}`);
  if (!decision.allow) return null;

  // Local deactivation, password changes and a suite sign-out, enforced on every token refresh.
  // Not gated by ACCESS_ENFORCEMENT: all three are explicit acts.
  const sid = typeof token.codefoxSid === "string" && token.codefoxSid ? token.codefoxSid : null;
  const standing = await sessionStanding(u.id, sid);
  if (standing.deactivated) return null;
  if (standing.suiteSignedOut) return null;
  if (sessionPredatesCredentials(token.authedAt, standing.credentialsChangedAt)) return null;
  return token;
}

/**
 * One indexed read: is the account switched off, when did its password last change, and has the suite session this
 * session belongs to (`sid`, a Codefox sign-in's) signed out since (`codefox_signed_out`, written by Admin's
 * back-channel sign-out). A session with no `sid` (a password or Google sign-in, or one from before) is never
 * touched by the last.
 */
async function sessionStanding(
  userId: string,
  sid: string | null,
): Promise<{ deactivated: boolean; credentialsChangedAt: string | null; suiteSignedOut: boolean }> {
  const db = getDb();
  if (!db) return { deactivated: false, credentialsChangedAt: null, suiteSignedOut: false };
  const [row] = await db<{ deactivated_at: string | null; password_set_at: string | null }[]>`
    select deactivated_at, password_set_at from users where id = ${userId} limit 1`;
  // Only a Codefox session reads the signed-out list, so a database without the table yet still signs people in.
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
 * True when a session signed in before the account's password last changed.
 * A session with no `authedAt` (minted before the field existed) is treated
 * as older than any change: failing closed costs one sign-in, failing open
 * would keep a stolen session alive through the reset meant to end it.
 */
export function sessionPredatesCredentials(authedAt: unknown, credentialsChangedAt: string | null): boolean {
  if (!credentialsChangedAt) return false;
  const changed = Date.parse(credentialsChangedAt);
  if (!Number.isFinite(changed)) return false;
  if (typeof authedAt !== "number" || !Number.isFinite(authedAt)) return true;
  return authedAt < changed;
}
