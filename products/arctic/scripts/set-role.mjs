#!/usr/bin/env node
/**
 * Operator CLI: set a user's Arctic role. The bootstrap escape hatch.
 *
 * Why this exists: `getSessionCtx` reads role as `u.role || (ADMIN_EMAILS
 * fallback)` — an explicit row beats the env, deliberately (an in-product
 * decision outranks configuration). The trap is bootstrapping: a person who
 * signs in BEFORE being added to ADMIN_EMAILS gets a row with an explicit
 * `member`, and from then on no env change can promote them. The in-product
 * fix (Settings → People) needs an existing admin — which a fresh self-host
 * may simply not have. This script is the sanctioned way out: committed,
 * reviewed, versioned, and refusing the one edit that bricks an install.
 *
 * Usage (inside the app container, which has DATABASE_URL):
 *   docker compose exec app node scripts/set-role.mjs <email> <admin|member>
 *
 * The role is read from the database per request, but the session JWT caches
 * it from sign-in — the person signs out and back in to see the change.
 */
import postgres from "postgres";

const [email, role] = process.argv.slice(2);
const usage = "usage: set-role.mjs <email> <admin|member>";
if (!email || !role) {
  console.error(usage);
  process.exit(2);
}
if (role !== "admin" && role !== "member") {
  console.error(`role must be "admin" or "member": got "${role}". ${usage}`);
  process.exit(2);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set: run this inside the app container.");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const [user] = await sql`select id, email, role from users where email = ${email.toLowerCase()}`;
  if (!user) {
    console.error(`No user with email ${email}. They must sign in once before a role can be set.`);
    process.exitCode = 1;
  } else if (user.role === role) {
    console.log(`${user.email} is already ${role}: nothing to do.`);
  } else {
    // The last-admin invariant, same rule the Settings → People UI enforces: an
    // install with zero admins cannot manage itself, and this script must not be
    // the tool that creates one. Checked and written in one transaction, so a
    // concurrent demotion in the UI cannot slip between the two.
    const refused = await sql.begin(async (tx) => {
      if (role === "member" && user.role === "admin") {
        await tx`lock table users in share row exclusive mode`;
        const [{ n }] = await tx`select count(*)::int as n from users where role = 'admin'`;
        if (n <= 1) return true;
      }
      await tx`update users set role = ${role} where id = ${user.id}`;
      return false;
    });
    if (refused) {
      console.error(`Refusing: ${user.email} is the last manager. Promote somebody else first.`);
      process.exitCode = 1;
    } else {
      console.log(`${user.email}: ${user.role} -> ${role}. They must sign out and back in for the session to pick it up.`);
    }
  }
} finally {
  await sql.end({ timeout: 5 });
}
