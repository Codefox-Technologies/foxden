import { and, eq, gt, sql } from "drizzle-orm";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { authSessions, identities, orgs } from "@/db/schema";
import { hasLiveGrant } from "@/modules/grants/service";

/**
 * Opaque tokens in a table, not this service's own assertions: **the console must not depend on the issuer it
 * administers**, or a broken keyring locks out whoever would fix it. Only `hashToken(token, 'session')` is
 * stored.
 */

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Twelve hours, not a product's thirty days: this session can grant every other one, so a stolen cookie must
 * not outlive the incident response.
 */
export const CONSOLE_SESSION_TTL_MS = SESSION_TTL_MS;

export interface ConsoleSession {
  identityId: string;
  email: string;
  name: string | null;
  image: string | null;
  orgId: string;
  orgName: string;
  role: string;
}

export async function createSession(
  db: Db,
  identityId: string,
  meta: { ip?: string | null; userAgent?: string | null; freshCredential?: boolean } = {},
): Promise<string> {
  const token = generateToken();
  await db.insert(authSessions).values({
    id: newId("ses"),
    identityId,
    tokenHash: hashToken(token, "session"),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
    freshCredential: meta.freshCredential ?? true,
  });
  return token;
}

/**
 * Checked on **every request**, never baked into the cookie: the row is live, the identity is `active`, its
 * org is `active`, and it holds a live `management` grant. Otherwise a revoked admin would keep the console
 * until the session lapses.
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

  // Best-effort: a failed update must not fail an authenticated request.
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
   * The session row's creation, since a session is only minted by a sign-in and never renewed. `null` for a
   * session whose sign-in never asked for the credential (the Foxden portal): it proves no fresh sign-in, so any
   * `max_age` asks again.
   */
  authTime: Date | null;
}

/**
 * Who is signed in, with no `management` requirement, for `/api/authorize`. The row, identity and org checks
 * are {@link validateSession}'s. The grant check is deliberately absent: whether this identity may use a
 * *product* is the issuance floor's job.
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
      freshCredential: authSessions.freshCredential,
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
    authTime: row.freshCredential ? row.authTime : null,
  };
}

/** A keyed digest of the `codefox_browser` cookie, so no product ever holds the cookie itself. */
export function browserSid(browserId: string): string {
  return hashToken(browserId, "sid");
}

export async function destroySession(db: DbOrTx, token: string): Promise<void> {
  if (!token) return;
  await db.delete(authSessions).where(eq(authSessions.tokenHash, hashToken(token, "session")));
}

export async function pruneExpiredSessions(db: DbOrTx): Promise<void> {
  await db.delete(authSessions).where(sql`${authSessions.expiresAt} < now()`);
}
