import { sql } from "drizzle-orm";
import { SETUP_REQUIRED, firstSignIn, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { AGENT_SIGN_IN_REFUSAL } from "./members";
import { needsSetup, type User } from "./bootstrap";

/**
 * The local account behind an admitted identity: find it, or make one.
 *
 * Before first boot (no user yet) only `SEED_OWNER_EMAIL` gets in, and comes
 * out the admin. Anybody else is `SETUP_REQUIRED`: a member made then closed
 * `/setup` (`needsSetup` is "no users") and left the install with no admin at
 * all. The rule is `@codefox/shared/auth/first-owner`'s, and Fennec's.
 *
 * After it, an existing row is returned untouched — a local admin stays an
 * admin, and a profile edited here is not overwritten by whatever Google
 * currently says. That is also what makes a pre-seeded admin row (migration
 * 0010, `scripts/provision-admin.ts`) work: the account exists before its first
 * sign-in, and the sign-in adopts it.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null },
): Promise<User | SetupRequired | typeof AGENT_SIGN_IN_REFUSAL> {
  const email = identity.email.trim().toLowerCase();
  const name = identity.name?.trim() || email.split("@")[0]!;
  const first = await firstSignIn<User>(db, {
    email,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: DbOrTx) => !(await needsSetup(q)),
    claim: async (tx: Tx) => {
      const [admin] = await tx.insert(users).values({ id: newId("usr"), email, name, role: "admin" }).returning();
      return admin!;
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  // Case-insensitive on purpose. /setup stores the address the operator
  // typed, so `Founder@Codefox.ai` is a real row — and an exact-match lookup
  // would provision a second, member-role account for the same person on
  // their first Google sign-in.
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  // An agent never signs in: not by a Google or Microsoft account
  // at its address, not through the Codefox leg. Refused before anything is linked or a session made.
  if (existing?.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  if (existing) return existing;

  // Always `member`: promotion stays a deliberate act rather than a side effect of logging in.
  const id = newId("usr");
  const [created] = await db.insert(users).values({ id, email, name, role: "member" }).returning();
  return created!;
}
