import "server-only";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { getDb } from "./db";
import { decideAccess } from "./access";
import { hashPassword, passwordPolicyError, verifyUserPassword } from "./password";
import { passwordLockout, type PasswordLockout } from "./password-lockout";
import { FIRST_ADMIN_LOCK_KEY, issueResetLink, RESET_TTL_HOURS } from "./password-reset-link.mjs";
import { defaultDomain, defaultOrgId, domainOf, isDomainAllowed, type AppUser } from "./tenancy";
import { addressAdmitted } from "./email-domains";

/**
 * Built-in email + password accounts — the way into a self-hosted Arctic with
 * no identity provider. Three ways an account gets a password, and one way it
 * is used:
 *
 *  - **First run** (`bootstrapFirstAdmin`): while the install has no users at
 *    all, the sign-in screen offers "create the admin account". The first
 *    account is an admin of the default org (`defaultOrgId()`), which is where
 *    a box that ran behind Basic-Auth already filed every meeting.
 *  - **Invitation** (`acceptInvite`): the People page's existing invite link
 *    (`/signin?invite=<token>`) lets the invitee choose a password; the
 *    invitation's org and role are the account's.
 *  - **Reset link** (`createResetLink` → `resetPassword`): an admin generates a
 *    one-time link on the People page — no mail server needed. 24 hours,
 *    single use.
 *  - **Sign-in** (`authorizePassword`): the Credentials provider's `authorize`
 *    and the form route both call it, so the two cannot disagree.
 *
 * "No users at all", not "this org has no users": orgs are derived from email
 * domains, so a per-org reading would let any stranger who reaches the screen
 * mint themselves an admin of a brand-new org. After the first account the
 * only ways in are an invitation or SSO.
 *
 * Every entry point honours `ALLOWED_EMAIL_DOMAINS`.
 */

// Shared with the operator CLI (`scripts/reset-link.mjs`).
export { FIRST_ADMIN_LOCK_KEY, RESET_TTL_HOURS };

export type PasswordAccountError =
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

function newUserId(): string {
  return "usr_" + randomUUID().replace(/-/g, "").slice(0, 16);
}

function now(): string {
  return new Date().toISOString();
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** A shape check, not a proof — the address is never mailed. */
export function looksLikeEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

/** True while the install has no account at all — the first-run screen. */
export async function hasAnyUser(): Promise<boolean> {
  const db = getDb();
  if (!db) return true;
  const [row] = await db<{ any: boolean }[]>`select exists (select 1 from users) as any`;
  return Boolean(row?.any);
}

function precheck(email: string, password: string): AccountResult | null {
  if (!getDb()) return { ok: false, error: "no_database" };
  if (!looksLikeEmail(email)) return { ok: false, error: "domain", message: "Enter a valid email address." };
  if (!isDomainAllowed(email)) {
    return { ok: false, error: "domain", message: "That email domain cannot sign in to this workspace." };
  }
  const policy = passwordPolicyError(password);
  if (policy) return { ok: false, error: "policy", message: policy };
  return null;
}

/**
 * Create the first account, as an admin, or refuse with `closed` when any
 * account already exists.
 *
 * The race this guards: two people opening a fresh box at once and both
 * submitting. A bare `insert … where not exists` still races at statement
 * granularity — both statements can snapshot an empty table before either
 * commits — so contenders serialize on a transaction-scoped advisory lock
 * first; the loser blocks until the winner commits, then sees its row. The
 * hash is computed BEFORE the lock so nobody holds it for 100 ms.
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

    // The default org — where a Basic-Auth-only box filed its meetings
    // (scripts/migrate.mjs creates the same row). If another org already owns
    // that domain (an EXPLICIT_ORG_DOMAINS remap), join that org instead.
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
      values (${newUserId()}, ${email}, ${name}, ${orgId}, 'admin', ${passwordHash}, ${at}, ${at})
      returning id, email, name, image, org_id, role`;
    return u;
  });
  if (!row) return { ok: false, error: "closed" };
  console.info(`[password] first manager created: ${row.id}`);
  return { ok: true, user: toUser(row) };
}

/** The live invitation behind a token, for the set-a-password screen. */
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
 * Turn a live invitation into an account with a password, in one
 * transaction: the invitation row is locked, re-checked and consumed in the
 * same breath as the user is created, so one link makes one account.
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
    // The rule the invitation was written under (`inviteMember`), so a link a
    // manager could send is a link the invitee can use.
    if (!addressAdmitted(email)) {
      return { ok: false, error: "domain", message: "That email domain cannot sign in to this workspace." };
    }
    const [existing] = await tx<{ id: string }[]>`select id from users where lower(email) = ${email}`;
    if (existing) {
      return { ok: false, error: "exists", message: "An account with this email already exists. Sign in instead." };
    }
    // An invitation from Codefox Admin can name an org this box has never
    // written a row for.
    await tx`
      insert into organizations (id, domain, name)
      values (${inv.org_id}, ${domainOf(email)}, ${domainOf(email)})
      on conflict do nothing`;
    const [org] = await tx<{ id: string }[]>`select id from organizations where id = ${inv.org_id}`;
    if (!org) return { ok: false, error: "invalid_link" };

    const at = now();
    const [u] = await tx<UserRow[]>`
      insert into users (id, email, name, org_id, role, password_hash, password_set_at, last_login)
      values (${newUserId()}, ${email}, ${name}, ${inv.org_id}, ${inv.role === "admin" ? "admin" : "member"},
              ${passwordHash}, ${at}, ${at})
      returning id, email, name, image, org_id, role`;
    await tx`update user_invites set used_at = ${at} where id = ${inv.id}`;
    return { ok: true, user: toUser(u) };
  });
}

/**
 * An admin's one-time reset link for somebody in their own org. Returns the
 * raw token exactly once; only its digest is stored. Generating a new link
 * retires any earlier live one for the same person.
 */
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

/** The account behind a live reset token, for the choose-a-password screen. */
export async function peekReset(token: string, at: Date = new Date()): Promise<{ email: string } | null> {
  const db = getDb();
  if (!db || !token) return null;
  const [row] = await db<{ email: string }[]>`
    select u.email from password_resets r join users u on u.id = r.user_id
     where r.token_hash = ${sha256Hex(token)} and r.used_at is null and r.expires_at > ${at.toISOString()}`;
  return row ? { email: row.email } : null;
}

/** Spend a reset link: set the password and burn the link, atomically. */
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
 * The one password check. `invalid` covers an unknown address, an account
 * with no password and a wrong password alike — and each burns one hash, so
 * neither the answer nor its timing says which. `denied` is said only to
 * somebody who knew the password: a deactivated account, one the console has
 * revoked, or one whose domain is no longer allowed.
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

  // The guess takes its place before the hash is checked, so guesses fired together count against the caps together.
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
