import { eq } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { insertFirstAdmin, setupTokenMissing as tokenMissing, setupTokenOk as tokenOk } from "@codefox/shared/auth/first-admin.ts";

export type User = typeof users.$inferSelect;

type SetupEnv = Pick<Env, "PAMPAS_SETUP_TOKEN" | "NODE_ENV">;

/**
 * Whether `given` opens the password first boot (Cape's rule, cape/lib/auth/bootstrap.ts). With a
 * `PAMPAS_SETUP_TOKEN`, only the same string, compared in constant time. Without one, anything does on a dev box or in
 * a test, and nothing does in production: an install whose vhost is live before /setup, or a restore that emptied
 * `users`, must not hand the first admin to whoever posts first. The sign-in first boot needs no token.
 */
export function setupTokenOk(given: unknown, e: SetupEnv = env()): boolean {
  return tokenOk(given, e.PAMPAS_SETUP_TOKEN, e.NODE_ENV);
}

/** Production with no `PAMPAS_SETUP_TOKEN`: first boot cannot open at all, so the setup page says how to give it one. */
export function setupTokenMissing(e: SetupEnv = env()): boolean {
  return tokenMissing(e.PAMPAS_SETUP_TOKEN, e.NODE_ENV);
}

/**
 * True while no person exists: the app is waiting for first boot. An agent does
 * not count (0016): Codefox Admin can provision one before anybody has signed
 * in, and it must not close first boot to the owner it is waiting for.
 */
export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.kind, "person")).limit(1);
  return rows.length === 0;
}

/**
 * Create the first and only self-registered user as an administrator. The
 * advisory lock and the guarded insert are
 * `@codefox/shared/auth/first-admin`; the table stays here.
 */
export async function bootstrapAdmin(
  db: DbOrTx,
  { email, name, password }: { email: string; name: string; password: string },
): Promise<User> {
  assertPasswordPolicy(password);
  // Keep argon2's cost outside the serialized database section.
  const passwordHash = await hashPassword(password);
  const user = await insertFirstAdmin<User>(db, users, {
    id: newId("usr"),
    email,
    name,
    passwordHash,
  }, { personsOnly: true });
  if (!user) {
    throw new Error("Registration is closed: this instance already has users");
  }
  return user;
}
