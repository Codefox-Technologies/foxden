import { eq } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedNewInstall } from "@/lib/library/new-install";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { insertFirstAdmin, setupTokenMissing as tokenMissing, setupTokenOk as tokenOk } from "@codefox/shared/auth/first-admin.ts";

export type User = typeof users.$inferSelect;

type SetupEnv = Pick<Env, "CORSAC_SETUP_TOKEN" | "NODE_ENV">;

/**
 * With a `CORSAC_SETUP_TOKEN`, only the same string, compared in constant time. Without one, anything does on
 * a dev box and nothing does in production: an install that is live before /setup, or a restore that emptied
 * `users`, must not hand the first admin to whoever posts first.
 */
export function setupTokenOk(given: unknown, e: SetupEnv = env()): boolean {
  return tokenOk(given, e.CORSAC_SETUP_TOKEN, e.NODE_ENV);
}

/** Production with no `CORSAC_SETUP_TOKEN`: first boot cannot open at all. */
export function setupTokenMissing(e: SetupEnv = env()): boolean {
  return tokenMissing(e.CORSAC_SETUP_TOKEN, e.NODE_ENV);
}

/**
 * An agent does not count as a person: Admin can provision one before anybody has signed in, and it must not
 * close first boot to the owner.
 */
export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.kind, "person")).limit(1);
  return rows.length === 0;
}

/** Closed the moment any user exists; after that invites are the only way in. */
export async function bootstrapAdmin(
  db: DbOrTx,
  { email, name, password }: { email: string; name: string; password: string },
): Promise<User> {
  assertPasswordPolicy(password);
  // Hash before touching the database: argon2's cost must sit outside the guarded section, or concurrent first
  // boots race the check.
  const passwordHash = await hashPassword(password);
  // The install's starting choices are written with its first person, or not at all
  // (lib/library/new-install.ts).
  const user = await db.transaction(async (tx) => {
    const made = await insertFirstAdmin<User>(tx, users, {
      id: newId("usr"),
      email,
      name,
      passwordHash,
    });
    if (made) await seedNewInstall(tx);
    return made;
  });
  if (!user) {
    throw new Error("Registration is closed: this instance already has users");
  }
  return user;
}
