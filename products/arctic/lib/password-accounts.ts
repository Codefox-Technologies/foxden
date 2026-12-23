import { isEmailAddress } from "@codefox/shared/email/address.ts";
import "server-only";
import { newPersonId } from "./ids";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { normalizeEmail } from "@codefox/shared/tenancy";
import { getDb } from "./db";
import { decideAccess } from "./access";
import { hashPassword, passwordPolicyError, verifyUserPassword } from "./password";
import { passwordLockout, type PasswordLockout } from "./password-lockout";
import { FIRST_ADMIN_LOCK_KEY, issueResetLink, RESET_TTL_HOURS } from "./password-reset-link.mjs";
import { defaultDomain, defaultOrgId, domainOf, isDomainAllowed, type AppUser } from "./tenancy";
import { addressAdmitted } from "./email-domains";

/**
 * The first account is an admin, and only while the install has no users at all: orgs come from email domains,
 * so asking per org would let any stranger make themselves an admin of a new one. After that, only an
 * invitation, a reset link or SSO. Every way in honours `ALLOWED_EMAIL_DOMAINS`.
 */

// `scripts/reset-link.mjs` uses it too.
export { RESET_TTL_HOURS };

type PasswordAccountError =
  | "no_database"
  | "policy"
  | "domain"
  | "closed"
  | "exists"
  | "invalid_link";

export type AccountResult = { ok: true; user: AppUser } | { ok: false; error: PasswordAccountError; message?: string };

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  org_id: string;
  role: string;
}

function toUser(u: UserRow): AppUser {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    image: u.image,
    orgId: u.org_id,
    role: u.role === "admin" ? "admin" : "member",
  };
}

function now(): string {
  return new Date().toISOString();
}

export async function hasAnyUser(): Promise<boolean> {
  const db = getDb();
  if (!db) return true;
  const [row] = await db<{ any: boolean }[]>`select exists (select 1 from users) as any`;
  return Boolean(row?.any);
}

function precheck(email: string, password: string): AccountResult | null {
  if (!getDb()) return { ok: false, error: "no_database" };
  if (!isEmailAddress(email)) return { ok: false, error: "domain", message: "Enter a valid email address." };
  if (!isDomainAllowed(email)) {
    return { ok: false, error: "domain", message: "That email domain cannot sign in to this workspace." };
  }
  const policy = passwordPolicyError(password);
  if (policy) return { ok: false, error: "policy", message: policy };
  return null;
}

/**
 * Refused with `closed` when any account exists. An `insert … where not exists` alone still races, so
 * contenders wait on an advisory lock. The hash is computed before the lock, so nobody holds it while hashing.
 */
export async function bootstrapFirstAdmin(input: {
  email: string;
  name?: string | null;
  password: string;
}): Promise<AccountResult> {
  const email = normalizeEmail(input.email);
  const refused = precheck(email, input.password);
  if (refused) return refused;
  const db = getDb()!;
  const passwordHash = await hashPassword(input.password);
  const name = input.name?.trim().slice(0, 120) || null;

  const row = await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK_KEY})`;
    const [taken] = await tx<{ any: boolean }[]>`select exists (select 1 from users) as any`;
    if (taken?.any) return null;

    // scripts/migrate.mjs makes the same row. When another org owns the domain (EXPLICIT_ORG_DOMAINS), join that
    // one.
    const domain = defaultDomain();
    let orgId = defaultOrgId();
    const label = domain.split(".")[0] || domain;
    await tx`
      insert into organizations (id, domain, name)
      values (${orgId}, ${domain}, ${label.charAt(0).toUpperCase() + label.slice(1)})
      on conflict do nothing`;
    const [exists] = await tx<{ id: string }[]>`select id from organizations where id = ${orgId}`;
    if (!exists) {
      const [owner] = await tx<{ id: string }[]>`select id from organizations where domain = ${domain}`;
      if (!owner) throw new Error(`could not resolve the default organization ${orgId}`);
      orgId = owner.id;
    }

    const at = now();
    const [u] = await tx<UserRow[]>`
      insert into users (id, email, name, org_id, role, password_hash, password_set_at, last_login)
      values (${newPersonId("usr")}, ${email}, ${name}, ${orgId}, 'admin', ${passwordHash}, ${at}, ${at})
      returning id, email, name, image, org_id, role`;
    return u;
  });
  if (!row) return { ok: false, error: "closed" };
  console.info(`[password] first manager created: ${row.id}`);
  return { ok: true, user: toUser(row) };
}

export async function peekInvite(token: string): Promise<{ email: string } | null> {
  const db = getDb();
  if (!db || !token) return null;
  const [row] = await db<{ email: string }[]>`
    select email from user_invites
     where token_hash = ${sha256Hex(token)}
       and used_at is null and revoked_at is null and expires_at > ${now()}`;
  return row ? { email: row.email } : null;
}

/**
 * The invitation is locked, checked again and consumed in the transaction that makes the user, so one link
 * makes one account.
 */
export async function acceptInvite(input: {
  token: string;
  name?: string | null;
  password: string;
}): Promise<AccountResult> {
  const db = getDb();
  if (!db) return { ok: false, error: "no_database" };
  const policy = passwordPolicyError(input.password);
  if (policy) return { ok: false, error: "policy", message: policy };
  const passwordHash = await hashPassword(input.password);
  const name = input.name?.trim().slice(0, 120) || null;

  return db.begin(async (tx): Promise<AccountResult> => {
    const [inv] = await tx<{ id: string; org_id: string; email: string; role: string }[]>`
      select id, org_id, email, role from user_invites
       where token_hash = ${sha256Hex(input.token)}
         and used_at is null and revoked_at is null and expires_at > ${now()}
       for update`;
    if (!inv) return { ok: false, error: "invalid_link" };
    const email = normalizeEmail(inv.email);
    // The rule the invitation was written under (`inviteMember`).
    if (!addressAdmitted(email)) {
      return { ok: false, error: "domain", message: "That email domain cannot sign in to this workspace." };
    }
    const [existing] = await tx<{ id: string }[]>`select id from users where lower(email) = ${email}`;
    if (existing) {
      return { ok: false, error: "exists", message: "An account with this email already exists. Sign in instead." };
    }
    // An invitation from Codefox Admin can name an org with no row yet.
    await tx`
      insert into organizations (id, domain, name)
      values (${inv.org_id}, ${domainOf(email)}, ${domainOf(email)})
      on conflict do nothing`;
    const [org] = await tx<{ id: string }[]>`select id from organizations where id = ${inv.org_id}`;
    if (!org) return { ok: false, error: "invalid_link" };

    const at = now();
    const [u] = await tx<UserRow[]>`
      insert into users (id, email, name, org_id, role, password_hash, password_set_at, last_login)
      values (${newPersonId("usr")}, ${email}, ${name}, ${inv.org_id}, ${inv.role === "admin" ? "admin" : "member"},
              ${passwordHash}, ${at}, ${at})
      returning id, email, name, image, org_id, role`;
    await tx`update user_invites set used_at = ${at} where id = ${inv.id}`;
    return { ok: true, user: toUser(u) };
  });
}

/** Returns the raw token exactly once: only its digest is stored. A new link retires any earlier one. */
export async function createResetLink(input: {
  orgId: string;
  userId: string;
  createdBy: string | null;
  now?: Date;
}): Promise<{ token: string; expiresAt: string } | null> {
  const db = getDb();
  if (!db) return null;
  const at = input.now ?? new Date();
  const [user] = await db<{ id: string }[]>`
    select id from users where id = ${input.userId} and org_id = ${input.orgId} and deactivated_at is null`;
  if (!user) return null;
  return issueResetLink(db, { userId: user.id, createdBy: input.createdBy, now: at });
}

export async function peekReset(token: string, at: Date = new Date()): Promise<{ email: string } | null> {
  const db = getDb();
  if (!db || !token) return null;
  const [row] = await db<{ email: string }[]>`
    select u.email from password_resets r join users u on u.id = r.user_id
     where r.token_hash = ${sha256Hex(token)} and r.used_at is null and r.expires_at > ${at.toISOString()}`;
  return row ? { email: row.email } : null;
}

/** Sets the password and burns the link in one step. */
export async function resetPassword(input: { token: string; password: string; now?: Date }): Promise<AccountResult> {
  const db = getDb();
  if (!db) return { ok: false, error: "no_database" };
  const policy = passwordPolicyError(input.password);
  if (policy) return { ok: false, error: "policy", message: policy };
  const passwordHash = await hashPassword(input.password);
  const at = (input.now ?? new Date()).toISOString();
  return db.begin(async (tx): Promise<AccountResult> => {
    const [reset] = await tx<{ id: string; user_id: string }[]>`
      select id, user_id from password_resets
       where token_hash = ${sha256Hex(input.token)} and used_at is null and expires_at > ${at}
       for update`;
    if (!reset) return { ok: false, error: "invalid_link" };
    await tx`update password_resets set used_at = ${at} where id = ${reset.id}`;
    const [u] = await tx<UserRow[]>`
      update users set password_hash = ${passwordHash}, password_set_at = ${at}
       where id = ${reset.user_id}
      returning id, email, name, image, org_id, role`;
    if (!u) return { ok: false, error: "invalid_link" };
    return { ok: true, user: toUser(u) };
  });
}

export type PasswordSignInResult =
  | { ok: true; user: AppUser }
  | { ok: false; reason: "locked"; retryAfterSeconds: number }
  | { ok: false; reason: "invalid" | "denied" };

/**
 * `invalid` covers an unknown address, an account with no password and a wrong password alike, and each burns
 * one hash, so neither the answer nor its timing says which. `denied` is said only to somebody who knew the
 * password.
 */
export async function authorizePassword(
  input: { email: string; password: string; ip: string },
  deps: { lockout?: PasswordLockout; now?: number } = {},
): Promise<PasswordSignInResult> {
  const lockout = deps.lockout ?? passwordLockout;
  const at = deps.now ?? Date.now();
  const email = normalizeEmail(input.email);
  const ip = input.ip || "unknown";
  const db = getDb();
  if (!db || !email || !input.password) return { ok: false, reason: "invalid" };

  // Counted before the hash is checked, so guesses fired together count against the limits.
  const attempt = await lockout.begin(email, ip, at);
  if (attempt.locked) return { ok: false, reason: "locked", retryAfterSeconds: attempt.retryAfterSeconds };

  let row: (UserRow & { password_hash: string | null; deactivated_at: string | null }) | undefined;
  try {
    [row] = await db<(UserRow & { password_hash: string | null; deactivated_at: string | null })[]>`
      select id, email, name, image, org_id, role, password_hash, deactivated_at
        from users where lower(email) = ${email} limit 1`;
    const good = await verifyUserPassword(row?.password_hash ?? null, input.password);
    if (!row || !good) {
      await attempt.fail();
      return { ok: false, reason: "invalid" };
    }
    await attempt.succeed();
  } finally {
    attempt.release();
  }

  if (row.deactivated_at || !addressAdmitted(row.email)) return { ok: false, reason: "denied" };
  const decision = await decideAccess(row.id);
  if (!decision.allow) {
    console.warn(`[access] denied password sign-in for ${row.id}: ${decision.reason}`);
    return { ok: false, reason: "denied" };
  }
  await db`update users set last_login = ${new Date(at).toISOString()} where id = ${row.id}`;
  return { ok: true, user: toUser(row) };
}
