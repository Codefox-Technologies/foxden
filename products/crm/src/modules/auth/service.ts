import type { Role } from "@codefox/shared/access";
import { and, eq, gt, isNull } from "drizzle-orm";
import { firstSignIn } from "@codefox/shared/auth/first-owner.ts";
import { assertPasswordPolicy, hashPassword, verifyPassword } from "@codefox/shared/auth/password.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { authSessions, setupTokens, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { MEMBERSHIP_LOCK_KEY, claimInviteForEmail, setMemberActive } from "./members";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Read through `seesTeam()`. */
  seesTeam?: boolean;
}

export interface SessionMeta {
  ip?: string | null;
  userAgent?: string | null;
  /** The assertion's `sid`, on a Codefox sign-in; none on any other door. */
  codefoxSid?: string | null;
}

/** For a user already authenticated: this only mints the token. */
export async function createSession(
  db: DbOrTx,
  userId: string,
  meta: SessionMeta = {},
): Promise<string> {
  const token = generateToken();
  await db.insert(authSessions).values({
    id: newId("ses"),
    userId,
    tokenHash: hashToken(token, "session"),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 400) ?? null,
    codefoxSid: meta.codefoxSid ?? null,
  });
  return token;
}

/**
 * The break-glass door that keeps Fennec usable when Codefox Admin is down. A row with no hash is an
 * SSO-only account: `loginWithPassword` must refuse it as `no_password` before anything is verified, and
 * the shared `verifyPassword` reads a malformed hash as a wrong password, never as a throw.
 */
type PasswordLoginRefusal = "no_account" | "no_password" | "wrong_password" | "disabled";

type PasswordLoginResult =
  | { ok: true; token: string; user: SessionUser }
  | { ok: false; refusal: PasswordLoginRefusal };

/**
 * `no_account`, `no_password` and `wrong_password` are told apart on purpose, so an SSO-only person is
 * sent to the right button. A stranger can therefore tell whether an email has an account: an accepted
 * trade.
 */
export async function loginWithPassword(
  db: DbOrTx,
  email: string,
  password: string,
  meta: SessionMeta = {},
): Promise<PasswordLoginResult> {
  // No password door in the playground, even for an account that somehow holds a hash.
  if (env().PLAYGROUND_MODE === "on") return { ok: false, refusal: "disabled" };
  const normalized = email.trim().toLowerCase();
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      passwordHash: users.passwordHash,
      disabledAt: users.disabledAt,
      kind: users.kind,
    })
    .from(users)
    .where(eq(users.email, normalized))
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, refusal: "no_account" };
  // An agent is refused as an account that cannot sign in, not as one that has not set a password yet.
  if (row.disabledAt || row.kind === "agent") return { ok: false, refusal: "disabled" };
  if (!row.passwordHash) return { ok: false, refusal: "no_password" };
  if (!(await verifyPassword(row.passwordHash, password))) {
    return { ok: false, refusal: "wrong_password" };
  }

  const token = await createSession(db, row.id, meta);
  return {
    ok: true,
    token,
    user: { id: row.id, email: row.email, name: row.name, role: row.role },
  };
}

/**
 * The caller's own account only; there is deliberately no way to reset somebody else's here. Revokes every
 * session of the account in the same transaction, or somebody who briefly held a session could plant a
 * password and keep the live cookie too. The caller is logged out as well: to stay signed in, mint a new
 * session with `createSession` and re-set the cookie.
 */
export async function setPassword(db: DbOrTx, userId: string, password: string): Promise<void> {
  assertPasswordPolicy(password);
  const passwordHash = await hashPassword(password);
  await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
  await db.delete(authSessions).where(eq(authSessions.userId, userId));
  await writeAudit(db, {
    actorUserId: userId,
    action: "user.password_set",
    entityType: "user",
    entityId: userId,
  }).catch(() => {});
}

/**
 * Recorded on the `user.provisioned` audit line, the only lasting evidence of how somebody first got in.
 * `setup_link` and `invite_link` are the password onboarding's (`onboarding.ts`).
 */
type SsoProvenance = "google_sso" | "codefox_sso" | "entra_sso" | "setup_link" | "invite_link";

/**
 * The caller has already decided admission, so the identity is trusted here. Null for a disabled account
 * (SSO must not undo that) and for an agent, which never signs in. `SEED_OWNER_EMAIL` comes out an admin
 * only while the instance has no active admin (`@codefox/shared/auth/first-owner`), so it can never take
 * over one that has. `knownOnly` is for a verified address whose domain is not admitted: only an enabled
 * account, a live invitation or that first owner signs in, and anybody else gets null. The callback sets
 * it only where the provider answers for the address now (`googleOwnsAddress`). It is decided here so the
 * check and the claim are one step: an invitation revoked mid-sign-in cannot still mint a member.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null },
  via: SsoProvenance = "google_sso",
  knownOnly = false,
): Promise<SessionUser | null> {
  const email = identity.email.trim().toLowerCase();
  const first = await firstSignIn<SessionUser | null>(db, {
    email,
    ownerEmail: env().SEED_OWNER_EMAIL,
    // The membership lock, not the shared default: break-glass and the member rules take it too.
    lockKey: MEMBERSHIP_LOCK_KEY,
    isSetUp: hasActiveAdmin,
    claim: async (tx: DbOrTx) => {
      // A first admin by any door ends the password setup link (`onboarding.ts`).
      await tx.delete(setupTokens);
      return provisionSsoUser(tx, email, identity.name, via, true, knownOnly);
    },
  });
  if (first.kind === "first_admin") return first.user;
  // `ordinary`, and `not_owner` too: see above.
  return provisionSsoUser(db, email, identity.name, via, false, knownOnly);
}

/** A switched-off admin administers nothing. */
export async function hasActiveAdmin(db: DbOrTx): Promise<boolean> {
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt)))
    .limit(1);
  return Boolean(admin);
}

async function provisionSsoUser(
  db: DbOrTx,
  email: string,
  givenName: string | null,
  via: SsoProvenance,
  firstOwner: boolean,
  knownOnly: boolean,
): Promise<SessionUser | null> {
  const existing = (
    await db.select().from(users).where(eq(users.email, email)).limit(1)
  )[0];

  if (existing) {
    if (existing.disabledAt || existing.kind === "agent") return null;
    if (firstOwner) {
      await db.update(users).set({ role: "admin" }).where(eq(users.id, existing.id));
      await writeAudit(db, {
        actorUserId: existing.id,
        action: "user.role_changed",
        entityType: "user",
        entityId: existing.id,
        before: { role: existing.role },
        after: { role: "admin", via, firstOwner: true },
      });
    }
    return {
      id: existing.id,
      email: existing.email,
      name: existing.name,
      role: firstOwner ? "admin" : existing.role,
    };
  }

  // `member` unless an admin invited them as something else. With `knownOnly`, nobody invited means no
  // account.
  const invited = await claimInviteForEmail(db, email);
  const invitedRole = invited?.role ?? null;
  if (knownOnly && invitedRole === null && !firstOwner) return null;
  const role: Role = firstOwner ? "admin" : (invitedRole ?? "member");
  const seesTeam = role === "member" && invited?.seesTeam === true;
  return insertProvisionedUser(db, { email, name: givenName, role, seesTeam, via, invited: invitedRole !== null, firstOwner });
}

/**
 * The one shape every door writes. The caller has decided the role and checked that nobody holds the
 * address.
 */
export async function insertProvisionedUser(
  db: DbOrTx,
  input: {
    email: string;
    name: string | null;
    role: Role;
    seesTeam: boolean;
    via: SsoProvenance;
    invited: boolean;
    firstOwner: boolean;
    passwordHash?: string;
  },
): Promise<SessionUser> {
  const { email, role, seesTeam, via, invited, firstOwner } = input;
  const userId = newId("usr");
  const name = input.name || email.split("@")[0]!;
  await db.insert(users).values({ id: userId, email, name, role, seesTeam, passwordHash: input.passwordHash ?? null });
  await writeAudit(db, {
    actorUserId: userId,
    action: "user.provisioned",
    entityType: "user",
    entityId: userId,
    after: { email, role, via, invited, ...(seesTeam ? { seesTeam } : {}), ...(firstOwner ? { firstOwner: true } : {}) },
  });
  return { id: userId, email, name, role };
}

export async function validateSession(
  db: DbOrTx,
  token: string,
): Promise<SessionUser | null> {
  if (!token) return null;
  const tokenHash = hashToken(token, "session");
  const rows = await db
    .select({
      sessionId: authSessions.id,
      lastUsedAt: authSessions.lastUsedAt,
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      seesTeam: users.seesTeam,
      disabledAt: users.disabledAt,
    })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(
      and(eq(authSessions.tokenHash, tokenHash), gt(authSessions.expiresAt, new Date())),
    )
    .limit(1);
  const row = rows[0];
  if (!row || row.disabledAt) return null;

  // At most once a minute, to avoid write amplification.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await db
      .update(authSessions)
      .set({ lastUsedAt: new Date() })
      .where(eq(authSessions.id, row.sessionId));
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role, seesTeam: row.seesTeam };
}

export async function logout(db: DbOrTx, token: string): Promise<void> {
  await db.delete(authSessions).where(eq(authSessions.tokenHash, hashToken(token, "session")));
}

/** Read before the session is deleted, so the sign-out can end it at Admin too. */
export async function sessionSid(db: DbOrTx, token: string): Promise<string | null> {
  if (!token) return null;
  const [row] = await db
    .select({ sid: authSessions.codefoxSid })
    .from(authSessions)
    .where(eq(authSessions.tokenHash, hashToken(token, "session")))
    .limit(1);
  return row?.sid ?? null;
}

export async function destroySessionsBySid(db: DbOrTx, sid: string): Promise<number> {
  if (!sid) return 0;
  const gone = await db
    .delete(authSessions)
    .where(eq(authSessions.codefoxSid, sid))
    .returning({ id: authSessions.id });
  return gone.length;
}

export async function listUsers(db: DbOrTx) {
  return db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      seesTeam: users.seesTeam,
      kind: users.kind,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(users.createdAt);
}

/** Delegates to `members.ts#setMemberActive`, which refuses the last admin and ends the sessions. */
export async function setUserDisabled(
  db: DbOrTx,
  actorId: string,
  userId: string,
  disabled: boolean,
): Promise<void> {
  await setMemberActive(db, actorId, userId, !disabled);
}

/** Ties the calls CloudTalk reports to the person. Digits only; blank clears it. */
export async function setCloudtalkAgentId(db: DbOrTx, userId: string, raw: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const agentId = raw.trim();
  if (agentId && !/^\d{1,15}$/.test(agentId)) return { ok: false, error: "Enter the numeric Agent ID from CloudTalk (digits only)." };
  await db.update(users).set({ cloudtalkAgentId: agentId || null }).where(eq(users.id, userId));
  return { ok: true };
}
