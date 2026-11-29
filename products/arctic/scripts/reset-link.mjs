#!/usr/bin/env node
/**
 * Operator CLI: print a one-time password-reset link. The way back into a box
 * nobody can sign in to — SSO taken away from under its users, or the only
 * admin's password forgotten — without an admin session to click "Reset link"
 * on the People page. Same code as that button (`lib/password-reset-link.mjs`):
 * 24 hours, single use, stored hashed, and it retires any earlier link.
 *
 * On an install with no accounts at all, an unknown address becomes the first
 * admin (no password yet; the link sets it).
 *
 * Usage (inside the app container, which has DATABASE_URL and APP_URL):
 *   docker compose exec app node scripts/reset-link.mjs <email>
 *
 * Send the printed link to the person (or open it yourself). It changes their
 * password and signs them out everywhere they were signed in.
 */
import postgres from "postgres";
import { resetLinkForEmail, RESET_TTL_HOURS } from "../lib/password-reset-link.mjs";

const [email] = process.argv.slice(2);
if (!email) {
  console.error("usage: reset-link.mjs <email>");
  process.exit(2);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set: run this inside the app container.");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const result = await resetLinkForEmail(sql, { email });
  if (!result.ok) {
    console.error(result.message);
    process.exitCode = 1;
  } else {
    if (result.createdAdmin) console.log(`Created ${result.email} as the first manager of this install.`);
    console.log(`Password reset link for ${result.email} (works once, for ${RESET_TTL_HOURS} hours):`);
    console.log("");
    console.log(`  ${result.url}`);
    console.log("");
    if (!result.hasBase) console.log("APP_URL is not set: put this install's address in front of the path.");
  }
} finally {
  await sql.end({ timeout: 5 });
}
