import { eq, sql } from "drizzle-orm";
import { SETUP_REQUIRED, firstSignIn, ownerNameToTake, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { GUEST_LABEL, isGuestAddress, isGuestHandle } from "@/lib/guest-label";
import { seedNewInstall } from "@/lib/library/new-install";
import { AGENT_SIGN_IN_REFUSAL } from "./agents";
import { needsSetup, type User } from "./bootstrap";
import { claimInviteForEmail } from "./invite";

/**
 * Before first boot only `SEED_OWNER_EMAIL` gets in, and comes out the admin; anybody else is
 * `SETUP_REQUIRED`, because a member made then would close `/setup` and could leave the install with no admin.
 * `admitted` is the Admin door's: an Owner gave this person the product, so the owner's account is made then
 * too.
 * After that an existing row is returned untouched: role and profile are not overwritten by the identity
 * provider. An agent's row is never signed in to.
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
      // An invitation the owner also held is spent with the account; the role is admin regardless.
      await claimInviteForEmail(tx, owner.email);
      const [admin] = await tx.insert(users).values({ id: newId("usr"), email: owner.email, name: owner.name?.trim() || owner.email.split("@")[0]!, role: "admin" }).returning();
      await seedNewInstall(tx);
      return admin!;
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  // Case-insensitive: /setup and invites store the address as typed, and an exact match would provision a second
  // account for the same person.
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (existing?.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  const ownName = existing && ownerNameToTake(existing, identity, env().SEED_OWNER_EMAIL);
  if (ownName) return (await db.update(users).set({ name: ownName }).where(eq(users.id, existing.id)).returning())[0]!;
  if (existing) return existing;

  // `member` unless the address was invited as something else: signing in never promotes. The claim and the
  // insert commit together, so a failed insert cannot burn the invitation.
  return db.transaction(async (tx) => {
    const role = (await claimInviteForEmail(tx, email)) ?? "member";
    const id = newId("usr");
    const [created] = await tx.insert(users).values({ id, email, name, role }).returning();
    return created!;
  });
}

/**
 * Only for a guest's row on the playground, which the callback decides. Never a name that is the address
 * prefix again: that falls back to "Guest".
 */
export async function refreshGuestName(db: DbOrTx, user: User, assertedName: string | null): Promise<User> {
  if (!isGuestAddress(user.email)) return user;
  const asserted = assertedName?.trim();
  const name = asserted && !isGuestHandle(asserted) ? asserted : GUEST_LABEL;
  if (user.name === name) return user;
  await db.update(users).set({ name }).where(eq(users.id, user.id));
  return { ...user, name };
}
