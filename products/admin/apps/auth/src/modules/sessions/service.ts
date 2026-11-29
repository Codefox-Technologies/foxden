import { and, eq, gt, sql } from "drizzle-orm";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { authSessions, identities, orgs } from "@/db/schema";
import { hasLiveGrant } from "@/modules/grants/service";

/**
 * The console's own admin sessions.
 *
 * Deliberately opaque server-side tokens in a table, not this service's own
 * assertions: **the console must not depend on the issuer it administers.** If
 * assertion issuance breaks — a corrupted keyring, a bad rotation, an expired
 * key — an admin still has to be able to log in and fix it. A console that
 * authenticates with the thing it exists to repair is a console you cannot
 * reach on the day you need it.
 *
 * The token is random and never stored; the row holds `hashToken(token,
 * 'session')` under this service's `codefox-auth:` purpose prefix.
 */

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Twelve hours, not Fennec's thirty days.
 *
 * This session grants the power to grant every other session in the suite. The
 * cost of a short TTL here is one Google redirect a day for a handful of staff;
 * the cost of a long one is a stolen console cookie that outlives the incident
 * response. Google's own re-auth makes the renewal nearly invisible.
 */
export const CONSOLE_SESSION_TTL_MS = SESSION_TTL_MS;

export interface ConsoleSession {
  identityId: string;
  email: string;
  name: string | null;
  image: string | null;
  orgId: string;
  orgName: string;
  /** The `management` role this admin holds, in the console's own vocabulary. */
  role: string;
}

export async function createSession(
  db: Db,
  identityId: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): Promise<string> {
  const token = generateToken();
  await db.insert(authSessions).values({
    id: newId("ses"),
    identityId,
    tokenHash: hashToken(token, "session"),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });
  return token;
}

/**
 * Resolve a session cookie to the admin behind it, or `null`.
 *
 * Four things must all hold, and they are checked on **every request** rather
 * than baked into the cookie at sign-in:
 *
 *   1. the session row exists and has not expired,
 *   2. the identity is still `active`,
 *   3. its org is still `active`,
 *   4. it still holds a live `management` grant.
 *
 * Baking any of them into the token would mean a revoked admin keeps the
 * console until their session lapses — and the console is where you go to
 * revoke people. This service reading its own tables per request is not the
 * thing invariant 1 forbids; that rule is about *products* calling this service.
 */
export async function validateSession(
  db: DbOrTx,
  token: string,
): Promise<ConsoleSession | null> {
  if (!token) return null;

  const rows = await db
    .select({
      sessionId: authSessions.id,
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      image: identities.image,
      status: identities.status,
      orgId: identities.orgId,
      orgName: orgs.name,
      orgStatus: orgs.status,
    })
    .from(authSessions)
    .innerJoin(identities, eq(authSessions.identityId, identities.id))
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(
      and(
        eq(authSessions.tokenHash, hashToken(token, "session")),
        gt(authSessions.expiresAt, new Date()),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.status !== "active" || row.orgStatus !== "active") return null;

  const grant = await hasLiveGrant(db, row.identityId, "management");
  if (!grant) return null;

  // Best-effort, and deliberately not awaited into the caller's critical path
  // beyond the write itself: `last_used_at` is for an operator reading the
  // sessions list, and a failed update must not fail an authenticated request.
  await db
    .update(authSessions)
    .set({ lastUsedAt: sql`now()` })
    .where(eq(authSessions.id, row.sessionId))
    .catch(() => {});

  return {
    identityId: row.identityId,
    email: row.email,
    name: row.name,
    image: row.image,
    orgId: row.orgId,
    orgName: row.orgName,
    role: grant.role,
  };
}

export interface AuthIdentitySession {
  identityId: string;
  email: string;
  name: string | null;
  orgId: string;
  /**
   * When this person actually signed in here: the session row's creation, since a session is only ever minted by
   * a sign-in and never renewed. The assertion's `auth_time` (amendment S4), what a product's step-up checks.
   */
  authTime: Date;
}

/**
 * Resolve a session cookie to the **identity** behind it, with no `management`
 * requirement — the general "who is signed in at the auth service" question the
 * IdP (`/api/authorize`) asks, as opposed to {@link validateSession}'s "which
 * admin is this".
 *
 * The same three transport-and-status checks run (row live, identity active,
 * org active), because a suspended person or a suspended org must lose their
 * suite session on the next request just as they lose the console. What is
 * deliberately absent is the grant check: whether this identity may use a given
 * *product* is the issuance floor's job (`/api/authorize` re-reads a live grant
 * for the target app from the database), not the session's — most identities in
 * this database hold a product grant and no `management` grant at all, and they
 * must be able to sign into their product through here.
 */
export async function validateAuthSession(
  db: DbOrTx,
  token: string,
): Promise<AuthIdentitySession | null> {
  if (!token) return null;

  const rows = await db
    .select({
      sessionId: authSessions.id,
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      status: identities.status,
      orgId: identities.orgId,
      orgStatus: orgs.status,
      authTime: authSessions.createdAt,
    })
    .from(authSessions)
    .innerJoin(identities, eq(authSessions.identityId, identities.id))
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(
      and(
        eq(authSessions.tokenHash, hashToken(token, "session")),
        gt(authSessions.expiresAt, new Date()),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.status !== "active" || row.orgStatus !== "active") return null;

  await db
    .update(authSessions)
    .set({ lastUsedAt: sql`now()` })
    .where(eq(authSessions.id, row.sessionId))
    .catch(() => {});

  return {
    identityId: row.identityId,
    email: row.email,
    name: row.name,
    orgId: row.orgId,
    authTime: row.authTime,
  };
}

/**
 * The browser's suite id a product is told at sign-in (the assertion's `sid`) and named by in a sign-out:
 * a keyed digest of the browser's `codefox_browser` cookie, so no product ever holds the cookie itself.
 */
export function browserSid(browserId: string): string {
  return hashToken(browserId, "sid");
}

export async function destroySession(db: DbOrTx, token: string): Promise<void> {
  if (!token) return;
  await db.delete(authSessions).where(eq(authSessions.tokenHash, hashToken(token, "session")));
}

/** Housekeeping: remove expired rows. Safe to call on any request path. */
export async function pruneExpiredSessions(db: DbOrTx): Promise<void> {
  await db.delete(authSessions).where(sql`${authSessions.expiresAt} < now()`);
}
