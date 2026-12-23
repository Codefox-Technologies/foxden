#!/usr/bin/env node
/**
 * The first owner's setup link, for an instance where the password is the only door. While it has no
 * active admin, this issues `APP_ORIGIN/setup/<token>`, where the owner (SEED_OWNER_EMAIL) chooses a name
 * and a password (`completeSetup` in src/modules/auth/onboarding.ts). Each run voids the link before it.
 * The migrate one-shot runs it (db-migrate.mjs --bootstrap) and logs the link. By hand, on the box:
 *
 *   cd /opt/codefox-crm
 *   docker compose -f docker-compose.deploy.yml exec -T app node scripts/setup-link.mjs
 *
 * The link is random, stored only as a SHA-256, works once, for 24 hours, and dies as soon as anybody is
 * an admin. It grants nothing the box's own DATABASE_URL does not.
 * Plain JavaScript that imports no app code: the one-shot has no APP_SECRET.
 */
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { z } from "zod/v3";

export const SETUP_LINK_TTL_MS = 24 * 60 * 60 * 1000;

/** The app hashes the token it is handed the same way. */
export const hashSetupToken = (token) => createHash("sha256").update(token).digest("hex");

/**
 * Why no link is issued here, or null when one may be. Any sign-in provider named at all means no link.
 * The app's own `signInDoors()` decides again when the link is used, so a provider this list does not know
 * makes a link that refuses.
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
    // MEMBERSHIP_LOCK_KEY in src/modules/auth/members.ts, which is TS; this runs under plain node.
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

export function setupLinkLines({ link, owner }) {
  return [
    `First owner: open this link to make ${owner} this instance's admin with a password (it works once, for 24 hours):`,
    `  ${link}`,
  ];
}

// Run by hand, not when db-migrate.mjs imports it.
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
