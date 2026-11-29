#!/usr/bin/env node
/**
 * The first owner's setup link (FNC-508).
 *
 * On an instance with no Google, Microsoft or Codefox Admin sign-in, the
 * password is the only door, and the first owner (SEED_OWNER_EMAIL) had no
 * account to use it with: the form answered "don't match an account" and the
 * only way in was break-glass and a pasted cookie. While such an instance has
 * no active admin, this issues a one-time link, `APP_ORIGIN/setup/<token>`,
 * where the owner chooses a name and a password and becomes the admin
 * (`completeSetup` in src/modules/auth/onboarding.ts).
 *
 * The migrate one-shot runs it after every migration (db-migrate.mjs
 * --bootstrap), so the link is in that service's log. Each run voids the link
 * before it. To issue a new one by hand, on the box:
 *   cd /opt/codefox-crm
 *   docker compose -f docker-compose.deploy.yml exec -T app node scripts/setup-link.mjs
 *
 * The link is random (32 bytes), stored only as a SHA-256 (no APP_SECRET: the
 * one-shot has none, as bootstrap.mjs explains), works once, for 24 hours,
 * and dies as soon as anybody is an admin. It grants nothing the box's own
 * DATABASE_URL does not: whoever reads this log can run break-glass anyway.
 *
 * Plain JavaScript that imports no app code, for db-migrate.mjs's reason.
 */
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { z } from "zod/v3";

export const SETUP_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** The stored form of a token: the app hashes what it is handed the same way. */
export const hashSetupToken = (token) => createHash("sha256").update(token).digest("hex");

/**
 * Why no link is issued here, or null when one may be. A coarse reading of the
 * doors: any sign-in provider named at all means the owner signs in through it
 * (`findOrCreateSsoUser`), so no link. The app's own `signInDoors()` decides
 * again when the link is used, so a provider this list does not know about
 * makes a link that refuses, never one that works beside it.
 *
 * @param {Record<string, string | undefined>} env
 */
export function setupLinkRefusal(env) {
  if (env.PEOPLE_MANAGED_BY === "admin") {
    return "Codefox Admin manages this instance's people (PEOPLE_MANAGED_BY=admin): sign in through Admin.";
  }
  if (env.CODEFOX_AUTH_ISSUER || env.GOOGLE_CLIENT_ID || env.ENTRA_CLIENT_ID) {
    return "This instance has a sign-in provider: sign in through it as SEED_OWNER_EMAIL to become the admin.";
  }
  if (!ownerEmail(env)) return "SEED_OWNER_EMAIL is not set to an address: set it in .env, then run this again.";
  return null;
}

/** SEED_OWNER_EMAIL as src/config/env.ts reads it: trimmed, lower-cased, nobody unless it is an address. */
function ownerEmail(env) {
  const owner = env.SEED_OWNER_EMAIL?.trim().toLowerCase();
  return owner && z.string().email().safeParse(owner).success ? owner : null;
}

/**
 * Issue a fresh link, voiding any earlier one, or say why not.
 *
 * @param {import("postgres").Sql} sql
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<{ link: string, owner: string } | { refusal: string }>}
 */
export async function issueSetupLink(sql, env) {
  const refusal = setupLinkRefusal(env);
  if (refusal) return { refusal };
  const owner = ownerEmail(env);
  return sql.begin(async (tx) => {
    // ponytail: MEMBERSHIP_LOCK_KEY in src/modules/auth/members.ts; that file is TS and this runs under plain node
    await tx`SELECT pg_advisory_xact_lock(601774318)`;
    const [admin] = await tx`SELECT 1 FROM users WHERE role = 'admin' AND disabled_at IS NULL LIMIT 1`;
    if (admin) return { refusal: "This instance already has a manager: they invite everyone else from Settings → People." };
    const [taken] = await tx`SELECT 1 FROM users WHERE email = ${owner} LIMIT 1`;
    if (taken) {
      return { refusal: `An account already holds ${owner}: use break-glass-session.mjs for it instead.` };
    }
    const token = randomBytes(32).toString("base64url");
    await tx`DELETE FROM setup_tokens`;
    await tx`
      INSERT INTO setup_tokens (token_hash, expires_at)
      VALUES (${hashSetupToken(token)}, ${new Date(Date.now() + SETUP_LINK_TTL_MS)})`;
    const origin = (env.APP_ORIGIN ?? "").trim().replace(/\/+$/, "");
    return { link: `${origin}/setup/${token}`, owner };
  });
}

/** What the log says about an issued link: one sentence, then the link. */
export function setupLinkLines({ link, owner }) {
  return [
    `First owner: open this link to make ${owner} this instance's admin with a password (it works once, for 24 hours):`,
    `  ${link}`,
  ];
}

// Run by hand (`node scripts/setup-link.mjs`), not when db-migrate.mjs imports it.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (!process.env.DATABASE_URL) {
    console.error("Usage: DATABASE_URL=... SEED_OWNER_EMAIL=... APP_ORIGIN=... node scripts/setup-link.mjs");
    process.exit(1);
  }
  const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    const issued = await issueSetupLink(sql, process.env);
    if ("refusal" in issued) {
      console.error(issued.refusal);
      process.exitCode = 1;
    } else {
      for (const line of setupLinkLines(issued)) console.log(line);
    }
  } finally {
    await sql.end();
  }
}
