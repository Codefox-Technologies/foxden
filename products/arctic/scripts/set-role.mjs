#!/usr/bin/env node
/**
 * Sets a user's role when no admin can. A person who signed in before being added to ADMIN_EMAILS has a row
 * that says `member`, and an explicit row beats the environment.
 * docker compose exec app node scripts/set-role.mjs <email> <admin|member>
 * The session keeps the role from sign-in, so the person signs out and back in.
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
    // Never leave an install with no admin. Checked and written in one transaction, so a demotion in the UI cannot
    // slip between the two.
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
