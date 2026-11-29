// Demo only. Gives the seeded Fennec admin a password, so the demo needs no Google sign-in.
// Agents reach Fennec through Admin's `codefox` gateway (demo/seed/admin-demo.mjs).
// Mounted into the image as scripts/demo-password.ts and run with `npx tsx`.
import { eq } from "drizzle-orm";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { db, sql } from "../src/db/client";
import { users } from "../src/db/schema";

async function main(): Promise<void> {
  const email = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase();
  const password = process.env.DEMO_PASSWORD;
  if (!email || !password) throw new Error("SEED_OWNER_EMAIL and DEMO_PASSWORD are required");
  const updated = await db
    .update(users)
    .set({ passwordHash: await hashPassword(password) })
    .where(eq(users.email, email))
    .returning({ id: users.id });
  if (!updated[0]) throw new Error(`no Fennec user ${email}; run scripts/seed-demo.ts first`);
  console.log(`  + password set for ${email}`);
  await sql.end();
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
