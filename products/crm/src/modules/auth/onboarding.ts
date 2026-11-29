import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { firstSignIn } from "@codefox/shared/auth/first-owner.ts";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { hashToken, sha256Hex } from "@/common/crypto";
import { DIRECTORY_COPY, isRole, type Role } from "@codefox/shared/access";
import { centralDirectoryConfig, env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { setupTokens, userInvites, users } from "@/db/schema";
import { invites } from "./invites";
import { MEMBERSHIP_LOCK_KEY, claimInviteForEmail, inviteMember } from "./members";
import { createSession, hasActiveAdmin, insertProvisionedUser, type SessionMeta, type SessionUser } from "./service";
import { signInDoor, signInDoors } from "./sign-in-doors";

/**
 * Getting into an instance whose only door is the password (FNC-508, the
 * smoke test). With no Google, Microsoft or Codefox Admin sign-in, the
 * first owner had no account until a first SSO sign-in that could never
 * happen, and an invitation was claimed only by such a sign-in, so nobody
 * could be added either. Two links close it, the standard self-hosted shape:
 *
 *  - the **setup link** (`/setup/<token>`), printed once by the migrate
 *    one-shot (`scripts/setup-link.mjs`): the first owner, SEED_OWNER_EMAIL,
 *    chooses a name and a password and becomes the admin, through
 *    `firstSignIn`'s lock and rule, the one every first admin passes;
 *  - the **invitation link** (`/invite/<token>`), handed to the inviter in
 *    Settings → People: the invitee chooses a name and a password and gets
 *    the role (and the sees-team flag) the invitation carries.
 *
 * Both work only while the password is the way in (`passwordIsTheDoor`).
 * With any provider configured, the setup link is refused and an invitation
 * is claimed by signing in through the provider, exactly as before, and in
 * admin mode (`PEOPLE_MANAGED_BY=admin`) Codefox Admin owns invitations.
 *
 * A token is checked inside the write that consumes it, so a refusal never
 * says which of wrong, expired or used it was.
 */

/** True when no sign-in provider is drawn, so the password is the only door, and Fennec manages its own people. */
export function passwordIsTheDoor(): boolean {
  return signInDoor(signInDoors()) === "none" && !features.peopleFromAdmin();
}

/** A token as the links carry it (32 random bytes, base64url); anything else is refused before it is hashed. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;

export type OnboardingResult = { ok: true; token: string; user: SessionUser } | { ok: false };

const REFUSED: OnboardingResult = { ok: false };

/** The name a person types, trimmed and capped; blank is refused by the caller. */
function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, 120);
}

/** The owner's address, while a setup link may be used at all. */
function setupOwner(): string | null {
  return passwordIsTheDoor() ? (env().SEED_OWNER_EMAIL ?? null) : null;
}

/**
 * Whether a setup link would work now, for its page (which reads, never
 * consumes). Null when it would not, else the address it sets up.
 */
export async function setupLinkOwner(db: DbOrTx, token: string): Promise<string | null> {
  const owner = setupOwner();
  if (!owner || !TOKEN_SHAPE.test(token)) return null;
  const [row] = await db
    .select({ tokenHash: setupTokens.tokenHash })
    .from(setupTokens)
    .where(and(eq(setupTokens.tokenHash, sha256Hex(token)), gt(setupTokens.expiresAt, new Date())))
    .limit(1);
  if (!row || (await hasActiveAdmin(db))) return null;
  return owner;
}

/**
 * Redeem a setup link: SEED_OWNER_EMAIL becomes the admin with this name and
 * password, signed in, and every setup link is gone.
 *
 * Under `firstSignIn` (the membership lock, then "no active admin"), the same
 * rule and lock as the owner's first SSO sign-in and break-glass, so two of
 * them at once make one admin. Refused when the token is not live, when the
 * instance has an admin, and when any account holds the address already (an
 * agent's, a disabled one, a member's): this link creates the owner, it never
 * takes over a row. Throws the password policy's own message for a short or
 * long password, which the form shows.
 */
export async function completeSetup(
  db: DbOrTx,
  token: string,
  input: { name: string; password: string },
  meta: SessionMeta = {},
): Promise<OnboardingResult> {
  assertPasswordPolicy(input.password);
  const name = cleanName(input.name);
  const owner = setupOwner();
  if (!owner || !name || !TOKEN_SHAPE.test(token)) return REFUSED;
  // Hashed before the lock: argon2's cost must not sit inside the guarded section.
  const passwordHash = await hashPassword(input.password);

  const first = await firstSignIn<OnboardingResult>(db, {
    email: owner,
    ownerEmail: owner,
    lockKey: MEMBERSHIP_LOCK_KEY,
    isSetUp: hasActiveAdmin,
    claim: async (tx: DbOrTx) => {
      const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, owner)).limit(1);
      if (taken) return REFUSED;
      const [burnt] = await tx
        .delete(setupTokens)
        .where(and(eq(setupTokens.tokenHash, sha256Hex(token)), gt(setupTokens.expiresAt, new Date())))
        .returning({ tokenHash: setupTokens.tokenHash });
      if (!burnt) return REFUSED;
      await tx.delete(setupTokens);
      // An invitation somebody left for the owner's address is spent by the account, as at an SSO first sign-in.
      await claimInviteForEmail(tx, owner);
      const user = await insertProvisionedUser(tx, {
        email: owner,
        name,
        role: "admin",
        seesTeam: false,
        via: "setup_link",
        invited: false,
        firstOwner: true,
        passwordHash,
      });
      return { ok: true, token: await createSession(tx, user.id, meta), user };
    },
  });
  if (first.kind === "first_admin") return first.user;
  // An admin exists: whatever links are left can never be used, so none is kept.
  if (first.kind === "ordinary") await db.delete(setupTokens);
  return REFUSED;
}

/** The address an invitation link is for, while it would work; null otherwise. For its page, which never consumes it. */
export async function inviteLinkEmail(db: DbOrTx, token: string): Promise<string | null> {
  if (!passwordIsTheDoor() || !TOKEN_SHAPE.test(token)) return null;
  return (await invites.findLive(db, token))?.email ?? null;
}

/**
 * Accept an invitation with a name and a password: a new account at the
 * invited address, with the role and sees-team flag the invitation carries,
 * signed in. The invitation is marked used in the same UPDATE that finds it,
 * so it works once; an address that has an account by now (any kind, an
 * agent's included) is refused and the invitation is spent with it, since it
 * can no longer apply to anybody.
 */
export async function acceptInviteWithPassword(
  db: DbOrTx,
  token: string,
  input: { name: string; password: string },
  meta: SessionMeta = {},
): Promise<OnboardingResult> {
  assertPasswordPolicy(input.password);
  const name = cleanName(input.name);
  if (!passwordIsTheDoor() || !name || !TOKEN_SHAPE.test(token)) return REFUSED;
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    const [invite] = await invites.claim(tx, eq(userInvites.tokenHash, hashToken(token, "invite")));
    if (!invite) return REFUSED;
    const email = invite.email.trim().toLowerCase();
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .limit(1);
    if (taken) return REFUSED;
    const user = await insertProvisionedUser(tx, {
      email,
      name,
      role: invite.role,
      seesTeam: invite.role === "member" && invite.seesTeam,
      via: "invite_link",
      invited: true,
      firstOwner: false,
      passwordHash,
    });
    return { ok: true, token: await createSession(tx, user.id, meta), user } as const;
  });
}

/**
 * Invite a colleague by email (Settings, People's Invite form and the `invite_member` MCP tool), an admin's act the
 * caller has already checked. Refused while Codefox Admin manages the people (the caller asks
 * `peopleChangeRefusal` first) or holds the directory, for an address that does not look like one, and for an
 * address that already has an account. Any role but a known one is a member: an invitation is the one place a typo
 * must not be able to mint an admin.
 *
 * `link` is what the person who invited passes on. With no sign-in provider the invitation is accepted from its own
 * link, where the person sets their name and a password (`acceptInviteWithPassword`, FNC-508): the token's one use.
 * Everywhere else it is the plain sign-in page, and nothing appended to it: `claimInviteForEmail` claims the
 * invitation by EMAIL when the invited address first signs in, so what an invited colleague needs is the sign-in page
 * and the knowledge that they must use the address they were invited at.
 */
export async function inviteTeammate(
  db: DbOrTx,
  actorId: string,
  input: { email: string; role?: string },
): Promise<{ ok: true; link: string } | { ok: false; error: string }> {
  const directory = centralDirectoryConfig();
  if (directory) return { ok: false, error: DIRECTORY_COPY.refusal(directory) };
  const email = input.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "That does not look like an email address" };
  const roleRaw = input.role ?? "member";
  const role: Role = isRole(roleRaw) ? roleRaw : "member";
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
    .limit(1);
  if (existing.length > 0) return { ok: false, error: `${email} already has an account` };
  const { token } = await inviteMember(db, actorId, { email, role });
  if (passwordIsTheDoor()) return { ok: true, link: `${env().APP_ORIGIN}/invite/${token}` };
  return { ok: true, link: `${env().APP_ORIGIN}/login` };
}
