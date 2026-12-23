import { eq } from "drizzle-orm";
import { insertFirstAdmin, setupTokenMissing as tokenMissing, setupTokenOk as tokenOk } from "@codefox/shared/auth/first-admin.ts";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { writeAudit } from "@/lib/audit/write";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { User } from "./session";

type SetupEnv = Pick<Env, "GROWTH_SETUP_TOKEN" | "NODE_ENV">;

/**
 * Whether `given` opens the password first boot. With a `GROWTH_SETUP_TOKEN`, only the same string, compared in
 * constant time. Without one, anything does on a dev box or in a test, and nothing does in production: an install
 * whose address is live before `/setup`, or a restore that emptied `users`, must not hand the first manager to
 * whoever posts first.
 */
export function setupTokenOk(given: unknown, e: SetupEnv = env()): boolean {
  return tokenOk(given, e.GROWTH_SETUP_TOKEN, e.NODE_ENV);
}

/** Production with no `GROWTH_SETUP_TOKEN`: the password first boot cannot open. */
export function setupTokenMissing(e: SetupEnv = env()): boolean {
  return tokenMissing(e.GROWTH_SETUP_TOKEN, e.NODE_ENV);
}

/**
 * True while no person exists. An agent does not count: Admin can make one before anybody has signed in, and it must
 * not close first boot.
 */
export async function needsSetup(db: DbOrTx): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.kind, "person")).limit(1);
  return rows.length === 0;
}

/** Null once a person exists. argon2's cost is paid before the lock. */
export async function bootstrapAdmin(db: DbOrTx, input: { email: string; name: string; password: string }): Promise<User | null> {
  assertPasswordPolicy(input.password);
  const passwordHash = await hashPassword(input.password);
  const email = input.email.trim().toLowerCase();
  const user = await insertFirstAdmin<User>(db, users, { id: newId("usr"), email, name: input.name.trim(), passwordHash }, { personsOnly: true });
  if (!user) return null;
  await writeAudit(db, { actor: { type: "user", id: user.id }, action: "user.first_manager", targetType: "user", targetId: user.id, meta: { via: "setup" } });
  return user;
}
