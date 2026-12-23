// Plain ESM with only node and `postgres`, because `scripts/reset-link.mjs` runs it as bare node in the app
// container, beside the People page's button. The env readers below mirror `lib/tenancy.ts` and
// `lib/deployment.ts` and must agree with them.

import { createHash, randomBytes, randomUUID } from "node:crypto";

export const RESET_TTL_HOURS = 24;

export const FIRST_ADMIN_LOCK_KEY = 874_233_917;

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Returns the raw token exactly once: only the digest is stored. An earlier live link is retired in the same
 * transaction. The caller has already decided the person may have one.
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
  // A copy: plain node cannot load the .ts module.
  const url = [env.APP_URL, env.AUTH_URL, env.PUBLIC_BASE_URL].map((v) => v?.trim()).find(Boolean);
  return url ? url.replace(/\/+$/, "") : "";
}

/**
 * For a box nobody can sign in to. With no accounts at all it makes the first admin, under the lock the
 * sign-in screen's form takes. Refused when the password door is off: the link would open a screen that cannot
 * use it.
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
    // The first-run form's lock: the empty check and the insert are one decision.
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
