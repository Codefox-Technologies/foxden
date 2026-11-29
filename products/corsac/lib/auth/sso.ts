import { eq, sql } from "drizzle-orm";
import { SETUP_REQUIRED, firstSignIn, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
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
 * The local account behind an admitted identity: find it, or make one.
 *
 * Before first boot (no user yet) only `SEED_OWNER_EMAIL` gets in, and comes
 * out the admin. Anybody else is `SETUP_REQUIRED` — an invitation from Codefox
 * Admin included: a member made then closed `/setup` (`needsSetup` is "no
 * users") and could leave the install with no admin at all. The rule is
 * `@codefox/shared/auth/first-owner`'s, and Fennec's.
 *
 * After it, an existing row is returned untouched — a local admin stays an
 * admin, and a profile edited here is not overwritten by whatever Google
 * currently says. An agent's row is never signed in to (0033): a Google or
 * Codefox account at its address is refused with `agent_cannot_sign_in`.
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
      // An invitation the owner also held is spent with the account, as any first sign-in's is; the role is admin regardless.
      await claimInviteForEmail(tx, email);
      const [admin] = await tx.insert(users).values({ id: newId("usr"), email, name, role: "admin" }).returning();
      // The install's own starting choices, with its first person (lib/library/new-install.ts).
      await seedNewInstall(tx);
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
  if (existing) return existing.kind === "agent" ? AGENT_SIGN_IN_REFUSAL : existing;

  // `member` unless somebody invited this address as something else — from
  // Settings → People or from Codefox Admin (`receiveMemberInvitation`).
  // Promotion stays a deliberate act rather than a side effect of logging in;
  // the invitation is that act, made before the login. The claim and the
  // insert commit together, so a failed insert cannot burn the invitation.
  return db.transaction(async (tx) => {
    const role = (await claimInviteForEmail(tx, email)) ?? "member";
    const id = newId("usr");
    const [created] = await tx.insert(users).values({ id, email, name, role }).returning();
    return created!;
  });
}

/**
 * A playground guest's stored name, brought up to what the assertion says now.
 * `findOrCreateSsoUser` names a user only at creation, and a guest row made before
 * Cloud sent a name holds the address prefix. Only a guest's row, only on the
 * playground's sign-in (the callback decides that); never a name that is the prefix
 * again: that falls back to "Guest". Returns the user as it now reads.
 */
export async function refreshGuestName(db: DbOrTx, user: User, assertedName: string | null): Promise<User> {
  if (!isGuestAddress(user.email)) return user;
  const asserted = assertedName?.trim();
  const name = asserted && !isGuestHandle(asserted) ? asserted : GUEST_LABEL;
  if (user.name === name) return user;
  await db.update(users).set({ name }).where(eq(users.id, user.id));
  return { ...user, name };
}
