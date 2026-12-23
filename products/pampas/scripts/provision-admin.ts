#!/usr/bin/env tsx
/**
 * Provision (or promote) an administrator on this instance: `/setup` closes the moment a user exists.
 * The account carries no password hash. Its holder signs in with Codefox, Google or Microsoft, and
 * `findOrCreateSsoUser` returns this row untouched, so the admin role survives the first sign-in. Idempotent.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/provision-admin.ts me@codefox.ai "My Name"
 */
import { sql as drizzleSql } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

const [rawEmail, rawName] = process.argv.slice(2);

async function main(): Promise<void> {
  if (!rawEmail) {
    console.error("usage: provision-admin.ts <email> [name]");
    process.exitCode = 1;
    return;
  }

  const email = rawEmail.trim().toLowerCase();
  const name = (rawName ?? "").trim() || email.split("@")[0]!;

  const [existing] = await db
    .select()
    .from(users)
    .where(drizzleSql`lower(${users.email}) = ${email}`)
    .limit(1);

  if (!existing) {
    const id = newId("usr");
    await db.insert(users).values({ id, email, name, role: "admin" });
    console.log(`created ${id} (${email}) as a manager: sign in with Codefox, Google or Microsoft to use it`);
  } else if (existing.role === "admin") {
    console.log(`${existing.id} (${existing.email}) is already a manager: nothing to do`);
  } else {
    await db.update(users).set({ role: "admin" }).where(drizzleSql`${users.id} = ${existing.id}`);
    console.log(`promoted ${existing.id} (${existing.email}) to manager`);
  }

  await sql.end();
}

// A `main()` wrapper rather than top-level await: tsx transforms these scripts
// against the app's tsconfig, which emits CJS, and esbuild refuses top-level
// await there. dev-seed.ts is shaped the same way for the same reason.
main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
