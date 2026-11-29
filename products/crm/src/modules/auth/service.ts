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
  /** A member who sees the team's numbers and records (migration 0206): read through `seesTeam()`. */
  seesTeam?: boolean;
}

export interface SessionMeta {
  ip?: string | null;
  userAgent?: string | null;
  /** The assertion's `sid`, on a Codefox sign-in; none on any other door. */
  codefoxSid?: string | null;
}

/**
 * Issue a session for an already-authenticated user. Authentication itself
 * happens in the SSO layer — this only mints the opaque token, so every code
 * path that logs someone in shares one definition of what a session is.
 */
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
 * Local password sign-in, alongside Google SSO — the break-glass door that
 * keeps Fennec usable when Codefox Admin is down. Hashing and verifying are
 * `@codefox/shared/auth/password` (argon2id; existing hashes verify unchanged).
 *
 * `users.password_hash` is nullable (migration 0016): a row with no hash is an
 * SSO-only account, not a broken one. `loginWithPassword` refuses a null hash
 * as `no_password` before anything is verified, and the shared `verifyPassword`
 * reads a malformed or empty hash as "wrong password", never as a throw a
 * caller might mishandle into "authenticated".
 */
type PasswordLoginRefusal = "no_account" | "no_password" | "wrong_password" | "disabled";

type PasswordLoginResult =
  | { ok: true; token: string; user: SessionUser }
  | { ok: false; refusal: PasswordLoginRefusal };

/**
 * Authenticate with email + password, and mint a session on success.
 *
 * Distinguishes `no_account` from `no_password` from `wrong_password` for the
 * caller to render an explicit message — deliberately, per the login UX this
 * accompanies: "no account with that email", "this account signs in with
 * Google, not a password", and "wrong password" are three different things to
 * tell someone, and collapsing them into one generic error would leave the
 * SSO-only case looking like a typo instead of a redirect to the Google
 * button. (This does mean a stranger can tell whether an email has an
 * account and, if so, whether it has a password — an accepted trade for an
 * internal 20-person tool; a public product would collapse `no_account` and
 * `wrong_password` into one message.)
 */
export async function loginWithPassword(
  db: DbOrTx,
  email: string,
  password: string,
  meta: SessionMeta = {},
): Promise<PasswordLoginResult> {
  // The playground has no password door, even for an account that somehow holds a hash (config/playground.ts).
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
  // An agent has no password to check, but it is refused as an account that
  // cannot sign in, not as one that merely has not set a password yet.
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
 * Set (or replace) the password on the calling user's own account.
 *
 * Reachable only from an authenticated Settings action — the session cookie
 * that got the caller here is the authorization, the same way linking Google
 * to an account requires being signed into it first. There is deliberately no
 * "reset someone else's password" path here; that stays an admin disabling
 * and re-inviting, or a database operation, not a self-service form.
 *
 * Setting the password revokes every existing session for the account, in the
 * same transaction — the portal already answers it this way in
 * `portal/invite.ts#consumePortalInvite`. Without it, somebody who briefly held
 * a session could plant a password and keep BOTH the live cookie and durable
 * credentials long after the borrowed browser was closed. Note that this logs
 * the caller out of their own browser too: a caller that wants to stay signed
 * in must mint a fresh session with `createSession` and re-set the cookie.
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
 * Which sign-in route provisioned an account. Recorded on the
 * `user.provisioned` audit line, which is the only lasting evidence of how
 * somebody first got in — and with three providers now, "google_sso" on every
 * row would be a lie the audit log tells forever. `setup_link` and
 * `invite_link` are the password onboarding's (`onboarding.ts`), not a provider.
 */
type SsoProvenance = "google_sso" | "codefox_sso" | "entra_sso" | "setup_link" | "invite_link";

/**
 * Resolve an already-admitted SSO identity to a user row, provisioning on
 * first sign-in. The caller is responsible for having decided admission — the
 * Workspace domain for Google, the tenant allowlist for Entra, the Fennec
 * grant for Codefox Admin — so by the time we get here the identity is
 * trusted.
 *
 * Returns null for a disabled account: disabling someone must survive them
 * signing in again, otherwise SSO would silently undo it. Returns null for an
 * agent too, by the same path: an agent never signs in, so an identity whose
 * address matches an agent's row is refused rather than handed its session.
 *
 * One address can come out an admin: `SEED_OWNER_EMAIL`, while the instance
 * has no active admin (FNC-95). A fresh install has nobody who can invite
 * anybody, so its owner is created as admin, or promoted from the member they
 * signed in as before the variable was set. Once any admin exists it is an
 * ordinary address, so it can never take over an instance that has one.
 * Granted here rather than pre-created by the first start, so that a corrected
 * address still works and nobody holds the role before signing in. An agent's
 * row at that address is refused like any other agent's, never promoted.
 * The decision and its lock are `@codefox/shared/auth/first-owner`'s, the rule
 * Cape, Corsac and Pampas follow too; Fennec's "set up" is an active admin, so
 * unlike theirs it admits everybody else before then as it always has — a
 * member here closes nothing, and the owner can still claim the instance.
 *
 * `knownOnly` is for a verified Google address whose domain the instance does
 * not admit (FNC-95): a public mail domain, or one it does not list. Such an
 * address signs in only as one the instance already knows — an enabled
 * account (never an agent's, refused above), a live invitation, the first
 * owner above — and anybody else gets null rather than a member's account.
 * The callback sets it only where Google answers for the address
 * (`googleOwnsAddress`: a Workspace or Gmail account), because only there does
 * a verified address still prove whose mailbox it is, the proof an invitation
 * relies on. It is decided here rather than before the call so that the check
 * and the claim are one step: an invitation revoked mid-sign-in cannot still
 * mint a member.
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

/** Fennec's "past first boot": somebody active administers it. A switched-off admin administers nothing. */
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

  // New teammate. `member` unless an admin invited them as something else —
  // promotion stays a deliberate act rather than a side effect of login, and
  // an invitation IS that deliberate act, made before the login instead of
  // after it. Without one this behaves exactly as it always has — unless the
  // domain did not admit them (`knownOnly`), when nobody invited means no account.
  const invited = await claimInviteForEmail(db, email);
  const invitedRole = invited?.role ?? null;
  if (knownOnly && invitedRole === null && !firstOwner) return null;
  const role: Role = firstOwner ? "admin" : (invitedRole ?? "member");
  const seesTeam = role === "member" && invited?.seesTeam === true;
  return insertProvisionedUser(db, { email, name: givenName, role, seesTeam, via, invited: invitedRole !== null, firstOwner });
}

/**
 * Make a new account and its `user.provisioned` audit line: the one shape
 * every door writes, the SSO sign-in above and the password onboarding's
 * setup and invitation links (`onboarding.ts`, which pass a `passwordHash`).
 * The caller has decided the role and checked that nobody holds the address.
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

  // Touch last_used_at at most once a minute to avoid write amplification.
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

/** The suite session a session belongs to, read before it is deleted so the sign-out can end it at Admin too. */
export async function sessionSid(db: DbOrTx, token: string): Promise<string | null> {
  if (!token) return null;
  const [row] = await db
    .select({ sid: authSessions.codefoxSid })
    .from(authSessions)
    .where(eq(authSessions.tokenHash, hashToken(token, "session")))
    .limit(1);
  return row?.sid ?? null;
}

/** Admin's back-channel sign-out: every session that browser's suite session minted here. */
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

/**
 * Switch an account off, or back on.
 *
 * Delegates to `members.ts#setMemberActive`, which adds the guard this function
 * never had: it would happily switch off the last administrator and leave the
 * workspace with nobody able to reach its own settings. The session purge and
 * the audit event are unchanged and now live there with it.
 *
 * Kept as a named export because every existing caller and test names it.
 */
export async function setUserDisabled(
  db: DbOrTx,
  actorId: string,
  userId: string,
  disabled: boolean,
): Promise<void> {
  await setMemberActive(db, actorId, userId, !disabled);
}

/**
 * The person's own CloudTalk agent id (Settings, Account and `set_my_cloudtalk_agent`), which ties the calls
 * CloudTalk reports to them. Digits only; blank clears it.
 */
export async function setCloudtalkAgentId(db: DbOrTx, userId: string, raw: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const agentId = raw.trim();
  if (agentId && !/^\d{1,15}$/.test(agentId)) return { ok: false, error: "Enter the numeric Agent ID from CloudTalk (digits only)." };
  await db.update(users).set({ cloudtalkAgentId: agentId || null }).where(eq(users.id, userId));
  return { ok: true };
}
