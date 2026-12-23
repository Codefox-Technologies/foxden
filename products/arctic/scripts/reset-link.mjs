#!/usr/bin/env node
/**
 * Prints a one-time password-reset link, for a box nobody can sign in to. The same code as the People page's
 * button (`lib/password-reset-link.mjs`): 24 hours, one use, and it retires any earlier link. On an install
 * with no accounts, an unknown address becomes the first admin.
 * docker compose exec app node scripts/reset-link.mjs <email>
 * The link changes that person's password and signs them out everywhere.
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
