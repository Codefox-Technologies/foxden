import { eq, sql } from "drizzle-orm";
import { SETUP_REQUIRED, firstSignIn, ownerNameToTake, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { AGENT_SIGN_IN_REFUSAL } from "./members";
import { needsSetup, type User } from "./bootstrap";

/**
 * Before first boot only `SEED_OWNER_EMAIL` gets in: a member made then would close `/setup` and leave the
 * install with no admin.
 * An existing row is returned untouched, so a local admin stays an admin and an edited profile is not overwritten.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null; admitted?: boolean },
): Promise<User | SetupRequired | typeof AGENT_SIGN_IN_REFUSAL> {
  const email = identity.email.trim().toLowerCase();
  const name = identity.name?.trim() || email.split("@")[0]!;
  const first = await firstSignIn<User>(db, {
    email,
    name: identity.name,
    admitted: identity.admitted,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: DbOrTx) => !(await needsSetup(q)),
    claim: async (tx: Tx, owner) => {
      const [admin] = await tx.insert(users).values({ id: newId("usr"), email: owner.email, name: owner.name?.trim() || owner.email.split("@")[0]!, role: "admin" }).returning();
      return admin!;
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  // Case-insensitive on purpose: /setup stores the address as typed, and an exact match would make a second, member
  // account for the same person.
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  // An agent never signs in: not by a Google or Microsoft account
  // at its address, not through the Codefox leg. Refused before anything is linked or a session made.
  if (existing?.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  const ownName = existing && ownerNameToTake(existing, identity, env().SEED_OWNER_EMAIL);
  if (ownName) return (await db.update(users).set({ name: ownName }).where(eq(users.id, existing.id)).returning())[0]!;
  if (existing) return existing;

  // Always `member`: promotion stays a deliberate act rather than a side effect of logging in.
  const id = newId("usr");
  const [created] = await db.insert(users).values({ id, email, name, role: "member" }).returning();
  return created!;
}
