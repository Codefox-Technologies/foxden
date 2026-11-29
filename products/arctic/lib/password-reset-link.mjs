// One-time password-reset links: the code both doors share.
//
// Plain ESM with no imports beyond node and `postgres`, because two very
// different callers use it:
//
//  - the People page's "Reset link" button, through `createResetLink` in
//    `lib/password-accounts.ts` (bundled by Next);
//  - the operator's recovery CLI, `scripts/reset-link.mjs`, which runs as bare
//    node inside the app container, where no TypeScript source ships
//    (the Dockerfile copies this file next to the other standalone scripts).
//
// The env readers below mirror `lib/tenancy.ts` and `lib/deployment.ts`;
// `lib/password-reset-link.test.ts` pins that they agree.

import { createHash, randomBytes, randomUUID } from "node:crypto";

export const RESET_TTL_HOURS = 24;

/** Serializes first-account creation; the same key `bootstrapFirstAdmin` takes. */
export const FIRST_ADMIN_LOCK_KEY = 874_233_917;

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

/** Digest of a raw link token, as stored in `password_resets.token_hash`. */
export function resetTokenHash(token) {
  return sha256Hex(token);
}

/**
 * Write a fresh reset link for `userId` and return its raw token, exactly once.
 * Only the digest is stored, and any earlier live link for the same person is
 * retired in the same transaction. The caller has already decided the person
 * may have one (exists, in the right org, not switched off).
 *
 * @param {import("postgres").Sql} sql
 * @param {{ userId: string; createdBy: string | null; now?: Date }} input
 * @returns {Promise<{ token: string; expiresAt: string }>}
 */
export async function issueResetLink(sql, input) {
  const at = input.now ?? new Date();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(at.getTime() + RESET_TTL_HOURS * 3_600_000).toISOString();
  await sql.begin(async (tx) => {
    await tx`
      update password_resets set used_at = ${at.toISOString()}
       where user_id = ${input.userId} and used_at is null`;
    await tx`
      insert into password_resets (id, user_id, token_hash, created_by, expires_at)
      values (${"pwr_" + randomUUID().replace(/-/g, "").slice(0, 16)}, ${input.userId}, ${sha256Hex(token)},
              ${input.createdBy}, ${expiresAt})`;
  });
  return { token, expiresAt };
}

function list(value) {
  return (value || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function domainOf(email) {
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).trim().toLowerCase();
}

export function isDomainAllowedIn(env, email) {
  const allowed = list(env.ALLOWED_EMAIL_DOMAINS);
  return !allowed.length || allowed.includes(domainOf(email));
}

/** `defaultOrgId()` and `defaultDomain()` from `lib/tenancy.ts`. */
export function defaultOrgFor(env) {
  const domain = list(env.ALLOWED_EMAIL_DOMAINS)[0] || "codefox.ai";
  for (const entry of list(env.EXPLICIT_ORG_DOMAINS)) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    const d = entry.slice(0, eq).trim();
    const orgId = entry.slice(eq + 1).trim();
    if (d === domain && orgId) return { domain, orgId };
  }
  return { domain, orgId: "org_" + domain.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") };
}

/** `passwordConfigured()` from `lib/deployment.ts`. */
export function passwordDoorOn(env) {
  const setting = env.ARCTIC_PASSWORD_SIGNIN?.trim().toLowerCase();
  if (setting === "off") return false;
  if (!(env.AUTH_SECRET || env.NEXTAUTH_SECRET) || !env.DATABASE_URL?.trim()) return false;
  if (env.RECALL_AUTH_IMPL === "shared") return false;
  const sso = Boolean(env.AUTH_GOOGLE_ID) || Boolean(env.AUTH_OIDC_ID) || Boolean(env.CODEFOX_AUTH_ISSUER?.trim());
  return setting === "on" || !sso;
}

/** `appBase()` from `lib/deployment.ts`. */
function appBaseIn(env) {
  // A copy, not an import: this file runs under plain node (scripts/reset-link.mjs), which cannot load the .ts module.
  const url = [env.APP_URL, env.AUTH_URL, env.PUBLIC_BASE_URL].map((v) => v?.trim()).find(Boolean);
  return url ? url.replace(/\/+$/, "") : "";
}

/**
 * `scripts/reset-link.mjs <email>`: a reset link for a box nobody can sign in
 * to — SSO removed from under its users, or the only admin's password lost.
 *
 *  - The account exists and is not switched off → a link for it.
 *  - No account by that address, and the install has no accounts at all → the
 *    first admin is created (default org, no password yet) and the link lets
 *    them choose one. Serialized against the sign-in screen's own first-run
 *    form on the same advisory lock, so the two cannot both make an admin.
 *  - Otherwise refused, with what to do instead.
 *
 * Refused too when the password door is off: the link would land on a sign-in
 * screen that cannot use it.
 *
 * @param {import("postgres").Sql} sql
 * @param {{ email: string; env?: Record<string, string | undefined>; now?: Date }} input
 * @returns {Promise<
 *   | { ok: true; email: string; createdAdmin: boolean; url: string; hasBase: boolean; token: string; expiresAt: string }
 *   | { ok: false; error: "email" | "door_off" | "domain" | "no_account" | "deactivated"; message: string }
 * >}
 */
export async function resetLinkForEmail(sql, input) {
  const env = input.env ?? process.env;
  const email = (input.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return { ok: false, error: "email", message: `"${input.email}" is not an email address.` };
  }
  if (!passwordDoorOn(env)) {
    return {
      ok: false,
      error: "door_off",
      message:
        "Password sign-in is off on this install, so a reset link would have nowhere to land. " +
        "Set ARCTIC_PASSWORD_SIGNIN=on in .env (it also needs DATABASE_URL and AUTH_SECRET), restart the app, and run this again.",
    };
  }
  if (!isDomainAllowedIn(env, email)) {
    return {
      ok: false,
      error: "domain",
      message: `${domainOf(email)} is not in ALLOWED_EMAIL_DOMAINS, so this address could not sign in with any password.`,
    };
  }

  const at = input.now ?? new Date();
  const found = await sql.begin(async (tx) => {
    // The same lock the first-run form takes: the empty-install check and the
    // insert below are one decision.
    await tx`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK_KEY})`;
    const [user] = await tx`select id, email, deactivated_at from users where lower(email) = ${email} limit 1`;
    if (user) return { user, created: false };
    const [taken] = await tx`select exists (select 1 from users) as any`;
    if (taken?.any) return null;

    const { domain, orgId } = defaultOrgFor(env);
    const label = domain.split(".")[0] || domain;
    await tx`
      insert into organizations (id, domain, name)
      values (${orgId}, ${domain}, ${label.charAt(0).toUpperCase() + label.slice(1)})
      on conflict do nothing`;
    let [org] = await tx`select id from organizations where id = ${orgId}`;
    if (!org) [org] = await tx`select id from organizations where domain = ${domain}`;
    if (!org) throw new Error(`could not resolve the default organization ${orgId}`);
    const [created] = await tx`
      insert into users (id, email, org_id, role)
      values (${"usr_" + randomUUID().replace(/-/g, "").slice(0, 16)}, ${email}, ${org.id}, 'admin')
      returning id, email, deactivated_at`;
    return { user: created, created: true };
  });

  if (!found) {
    return {
      ok: false,
      error: "no_account",
      message:
        `No account uses ${email}. Run this with the address of an existing admin, ` +
        "or have a manager invite them from Settings → People.",
    };
  }
  if (found.user.deactivated_at) {
    return {
      ok: false,
      error: "deactivated",
      message: `${email} is switched off. A manager turns it back on in Settings → People; a reset link would not get it in.`,
    };
  }

  const link = await issueResetLink(sql, { userId: found.user.id, createdBy: "cli", now: at });
  const path = `/signin?reset=${link.token}`;
  const base = appBaseIn(env);
  return {
    ok: true,
    email: found.user.email,
    createdAdmin: found.created,
    url: base ? base + path : path,
    hasBase: Boolean(base),
    token: link.token,
    expiresAt: link.expiresAt,
  };
}
