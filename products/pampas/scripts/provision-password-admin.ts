#!/usr/bin/env tsx
/**
 * Provision (or promote) an administrator who signs in with a **password**.
 *
 * **Why this exists.** `/setup` is the only path that mints a password admin,
 * and it closes the moment any user exists. `provision-admin.ts` covers the
 * SSO case but leaves `password_hash` NULL, so its account can only sign in
 * with Google. When SSO is unavailable (e.g. a redirect-URI mismatch on the
 * OAuth client) there was no reviewable way to get a working admin back in —
 * only a hand-edited row, which the house rule forbids. This script is that
 * act made repeatable: it hashes the password through the app's own argon2
 * path and enforces the same length policy as every other password surface.
 *
 * Idempotent on identity: run it again with a new password to rotate it. An
 * existing member is promoted to admin; an existing admin keeps the role and
 * just has its password reset.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/provision-password-admin.ts \
 *     me@codefox.ai 'a-strong-passphrase' "My Name"
 *
 * The email is stored lowercased; sign in with the lowercased form.
 */
import { sql as drizzleSql } from "drizzle-orm";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

const [rawEmail, rawPassword, rawName] = process.argv.slice(2);

async function main(): Promise<void> {
  if (!rawEmail || !rawPassword) {
    console.error("usage: provision-password-admin.ts <email> <password> [name]");
    process.exitCode = 1;
    return;
  }

  const email = rawEmail.trim().toLowerCase();
  const name = (rawName ?? "").trim() || email.split("@")[0]!;

  assertPasswordPolicy(rawPassword);
  const passwordHash = await hashPassword(rawPassword);

  const [existing] = await db
    .select()
    .from(users)
    .where(drizzleSql`lower(${users.email}) = ${email}`)
    .limit(1);

  if (!existing) {
    const id = newId("usr");
    await db.insert(users).values({ id, email, name, passwordHash, role: "admin" });
    console.log(`created ${id} (${email}) as a manager: sign in with email + password`);
  } else {
    await db
      .update(users)
      .set({ passwordHash, role: "admin" })
      .where(drizzleSql`${users.id} = ${existing.id}`);
    const verb = existing.role === "admin" ? "reset password for" : "promoted to manager and set password for";
    console.log(`${verb} ${existing.id} (${existing.email}): sign in with email + password`);
  }

  await sql.end();
}

// A `main()` wrapper rather than top-level await: tsx transforms these scripts
// against the app's tsconfig, which emits CJS, and esbuild refuses top-level
// await there. provision-admin.ts is shaped the same way for the same reason.
main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
