import { and, eq, isNull, sql } from "drizzle-orm";
import { SETUP_REQUIRED, firstSignIn, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { userInvites } from "@/lib/db/schema/auth";
import { newId } from "@/lib/ids";
import { AGENT_SIGN_IN_REFUSAL } from "./agents";
import { needsSetup, type User } from "./bootstrap";
import { provisionFirstTenant } from "./first-tenant";

/**
 * The local account behind an admitted identity: find it, or make one.
 *
 * Before first boot (no user yet) only `SEED_OWNER_EMAIL` gets in, and comes
 * out the admin with the instance's tenant, client and queue — what the
 * password `/setup` makes, in one transaction. Anybody else is
 * `SETUP_REQUIRED`: a member made then would close first boot (`needsSetup` is
 * "no users") and leave the install with no admin, ever. The rule is
 * `@codefox/shared/auth/first-owner`'s, and Fennec's.
 *
 * After it, an existing row is returned untouched — a local admin stays an
 * admin, and a profile edited here is not overwritten by whatever the identity
 * provider currently says — except that an open invitation is accepted by its
 * person's first sign-in. A new person is always `member`.
 */
export async function findOrCreateSsoUser(
  db: DbOrTx,
  identity: { email: string; name: string | null },
): Promise<User | SetupRequired | typeof AGENT_SIGN_IN_REFUSAL> {
  const email = identity.email.trim().toLowerCase();
  const first = await firstSignIn<User>(db, {
    email,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: DbOrTx) => !(await needsSetup(q)),
    claim: async (tx: Tx) => {
      const name = identity.name?.trim() || email.split("@")[0]!;
      const [admin] = await tx.insert(users).values({ id: newId("usr"), email, name, role: "admin" }).returning();
      await provisionFirstTenant(tx, { firstAdminId: admin!.id });
      return admin!;
    },
  });
  if (first.kind === "first_admin") return first.user;
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  // Case-insensitive on purpose. /setup and invites store the address the
  // operator typed, so `Founder@Codefox.ai` is a real row — and an exact-match
  // lookup would provision a second, member-role account for the same person
  // on their first Google sign-in.
  const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  // An agent (0089) never signs in: a Codefox or Google account at its address cannot adopt the row.
  if (existing?.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  // An invited account whose person signs in here has accepted the invitation: it was shown "Invited" for ever, left off
  // the lead's team board, and not counted as an active admin. Its blank name takes the identity's; its open link closes
  // (the person signs in with Codefox now). Nothing else about the row changes, and a deactivated one stays as it is.
  if (existing?.invitedAt && !existing.inviteAcceptedAt && !existing.deactivatedAt) {
    const name = existing.name?.trim() || identity.name?.trim() || email.split("@")[0]!;
    const [accepted] = await db.update(users).set({ name, inviteAcceptedAt: sql`clock_timestamp()` }).where(eq(users.id, existing.id)).returning();
    await db.update(userInvites).set({ usedAt: sql`clock_timestamp()` }).where(and(eq(userInvites.userId, existing.id), isNull(userInvites.usedAt)));
    return accepted!;
  }
  if (existing) return existing;

  // Always `member`: promotion stays a deliberate act rather than a side effect of logging in.
  const id = newId("usr");
  const name = identity.name?.trim() || email.split("@")[0]!;
  const [created] = await db.insert(users).values({ id, email, name, role: "member" }).returning();
  return created!;
}
