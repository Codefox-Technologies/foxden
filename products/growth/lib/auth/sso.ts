import { eq, sql } from "drizzle-orm";
import type { Role } from "@codefox/shared/access/membership.ts";
import type { ProvisionRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import { SETUP_REQUIRED, firstSignIn, ownerNameToTake, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { needsSetup } from "./bootstrap";
import { claimInviteForEmail } from "./invite";
import type { User } from "./session";

/** The refusal every sign-in door gives an agent's address (`/login?error=agent_cannot_sign_in`); Admin's word for it. */
export const AGENT_SIGN_IN_REFUSAL: ProvisionRefusal<"agent_cannot_sign_in"> = Object.freeze({ refuse: "agent_cannot_sign_in" });

/**
 * The account behind an identity Foxden Admin admitted: found, or made. Before first boot only `SEED_OWNER_EMAIL`
 * gets in and comes out the first manager, under the first manager's lock. Anybody else is `SETUP_REQUIRED` and
 * nothing is made: a member made then would close `/setup` and leave nobody to manage the install. `admitted` means
 * an Owner gave this person the product, so they need not wait for the owner.
 * An existing account is returned as it is, and an agent's address is refused. A new account is a member, or the
 * level an open invitation carried, until Admin's level replaces it while Admin manages people.
 */
export async function findOrCreateSsoUser(
  db: Db,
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
      const [manager] = await tx.insert(users).values({ id: newId("usr"), email: owner.email, name: owner.name?.trim() || owner.email.split("@")[0]!, role: "admin" }).returning();
      await writeAudit(tx, { actor: { type: "user", id: manager!.id }, action: "user.first_manager", targetType: "user", targetId: manager!.id, meta: { via: "codefox" } });
      return manager!;
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  // Case-insensitive: an invitation or /setup may have stored the address as typed.
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (existing?.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  const ownName = existing && ownerNameToTake(existing, identity, env().SEED_OWNER_EMAIL);
  if (ownName) return (await db.update(users).set({ name: ownName }).where(eq(users.id, existing.id)).returning())[0]!;
  if (existing) return existing;

  return db.transaction(async (tx) => {
    const role: Role = (await claimInviteForEmail(tx, email)) ?? "member";
    const [created] = await tx.insert(users).values({ id: newId("usr"), email, name, role }).onConflictDoNothing({ target: users.email }).returning();
    if (created) {
      await writeAudit(tx, { actor: { type: "user", id: created.id }, action: "user.joined", targetType: "user", targetId: created.id, meta: { via: "codefox", role } });
      return created;
    }
    // Two first sign-ins at once: the loser reads the winner's row.
    return (await tx.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1))[0]!;
  });
}
