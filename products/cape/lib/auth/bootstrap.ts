import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { provisionFirstTenant } from "./first-tenant";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { insertFirstAdmin, setupTokenMissing as tokenMissing, setupTokenOk as tokenOk } from "@codefox/shared/auth/first-admin.ts";

export type User = typeof users.$inferSelect;

/**
 * Stage 11 P0e (D36): whether `given` opens the password first boot. With a `CAPE_SETUP_TOKEN`, only the same string,
 * compared in constant time. Without one, anything does on a dev box or in a test — and nothing does in production
 * (full review, security I1): an operator who forgot the line, or a restore that emptied `users`, must not leave the
 * first admin to whoever posts first. The sign-in first boot needs no token: the owner's address, proven by Codefox,
 * is what a stranger cannot present.
 */
export function setupTokenOk(given: unknown): boolean {
  const e = env();
  return tokenOk(given, e.CAPE_SETUP_TOKEN, e.NODE_ENV);
}

/** Production with no `CAPE_SETUP_TOKEN`: first boot cannot open at all, so the setup page says how to give it one. */
export function setupTokenMissing(): boolean {
  const e = env();
  return tokenMissing(e.CAPE_SETUP_TOKEN, e.NODE_ENV);
}

/**
 * True while no person exists: the app is waiting for first boot. An agent (0089) alone does not close it: it never
 * signs in, so it would leave the install with nobody to set it up.
 */
export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.kind, "person")).limit(1);
  return rows.length === 0;
}

/**
 * Create the first and only self-registered user as an administrator. The
 * advisory lock and the guarded insert are
 * `@codefox/shared/auth/first-admin`; the table stays here. The instance's
 * tenant, client and queue are made in the same transaction
 * (`provisionFirstTenant`), so first boot leaves a whole install.
 */
export async function bootstrapAdmin(
  db: DbOrTx,
  { email, name, password }: { email: string; name: string; password: string },
): Promise<User> {
  assertPasswordPolicy(password);
  // Keep argon2's cost outside the serialized database section.
  const passwordHash = await hashPassword(password);
  const user = await db.transaction(async tx => {
    const admin = await insertFirstAdmin<User>(tx, users, {
      id: newId("usr"),
      email,
      name,
      passwordHash,
    }, { personsOnly: true });
    if (admin) await provisionFirstTenant(tx, { firstAdminId: admin.id });
    return admin;
  });
  if (!user) {
    throw new Error("Registration is closed: this instance already has users");
  }
  return user;
}
