import { and, eq, isNull, sql } from "drizzle-orm";
import { SETUP_REQUIRED, firstSignIn, ownerNameToTake, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { userInvites } from "@/lib/db/schema/auth";
import { newId } from "@/lib/ids";
import { AGENT_SIGN_IN_REFUSAL } from "./agents";
import { needsSetup, type User } from "./bootstrap";
import { provisionFirstTenant } from "./first-tenant";

/**
 * Before first boot only `SEED_OWNER_EMAIL` gets in, as the admin; anybody else is `SETUP_REQUIRED`, because a member made then would
 * close first boot and leave the install with no admin, ever. `admitted`: an Owner gave this person the product in Foxden Admin, so
 * they need not wait. An existing row is returned untouched, except that an open invitation is accepted. A new person is always
 * `member`.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null; admitted?: boolean },
): Promise<User | SetupRequired | typeof AGENT_SIGN_IN_REFUSAL> {
  const email = identity.email.trim().toLowerCase();
  const first = await firstSignIn<User>(db, {
    email,
    name: identity.name,
    admitted: identity.admitted,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: DbOrTx) => !(await needsSetup(q)),
    claim: async (tx: Tx, owner) => {
      const name = owner.name?.trim() || owner.email.split("@")[0]!;
      const [admin] = await tx.insert(users).values({ id: newId("usr"), email: owner.email, name, role: "admin" }).returning();
      await provisionFirstTenant(tx, { firstAdminId: admin!.id });
      return admin!;
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  // Case-insensitive on purpose: the operator typed the stored address, and an exact match would make a second,
  // member-role account for the same person.
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  // An agent never signs in: a Codefox or Google account at its address cannot adopt the row.
  if (existing?.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  // An invited account whose person signs in has accepted the invitation; without this it stays "Invited" and is not
  // counted as an active admin. Nothing else about the row changes, and a deactivated one stays as it is.
  if (existing?.invitedAt && !existing.inviteAcceptedAt && !existing.deactivatedAt) {
    const name = existing.name?.trim() || identity.name?.trim() || email.split("@")[0]!;
    const [accepted] = await db.update(users).set({ name, inviteAcceptedAt: sql`clock_timestamp()` }).where(eq(users.id, existing.id)).returning();
    await db.update(userInvites).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(userInvites.userId, existing.id), isNull(userInvites.usedAt)));
    return accepted!;
  }
  const ownName = existing && ownerNameToTake(existing, identity, env().SEED_OWNER_EMAIL);
  if (ownName) return (await db.update(users).set({ name: ownName }).where(eq(users.id, existing.id)).returning())[0]!;
  if (existing) return existing;

  const id = newId("usr");
  const name = identity.name?.trim() || email.split("@")[0]!;
  const [created] = await db.insert(users).values({ id, email, name, role: "member" }).returning();
  return created!;
}
