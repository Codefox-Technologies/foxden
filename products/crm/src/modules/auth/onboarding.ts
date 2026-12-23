import { and, eq, gt, sql } from "drizzle-orm";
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
 * For an instance whose only door is the password. The setup link (`/setup/<token>`, printed by
 * `scripts/setup-link.mjs`) makes SEED_OWNER_EMAIL the admin through `firstSignIn`'s lock and rule; the
 * invitation link (`/invite/<token>`) gives an invitee the role it carries. Both work only while
 * `passwordIsTheDoor`: with any provider configured, or with Admin managing people, they are refused. A
 * token is checked inside the write that consumes it, and a refusal never says whether it was wrong,
 * expired or used.
 */

/** No sign-in provider is drawn, and Fennec manages its own people. */
export function passwordIsTheDoor(): boolean {
  return signInDoor(signInDoors()) === "none" && !features.peopleFromAdmin();
}

/** 32 random bytes, base64url; anything else is refused before it is hashed. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;

export type OnboardingResult = { ok: true; token: string; user: SessionUser } | { ok: false };

const REFUSED: OnboardingResult = { ok: false };

/** Blank is refused by the caller. */
function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, " ").slice(0, 120);
}

/** Null when no setup link may be used at all. */
function setupOwner(): string | null {
  return passwordIsTheDoor() ? (env().SEED_OWNER_EMAIL ?? null) : null;
}

/**
 * For its page, which reads and never consumes. Null when the link would not work, else the address it
 * sets up.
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
 * Under `firstSignIn` (the membership lock, then "no active admin"), the same as the owner's first SSO
 * sign-in, so two at once make one admin. Refused when the token is not live, when the instance has an
 * admin, and when any account holds the address already: this link creates the owner, it never takes over
 * a row. Throws the password policy's own message, which the form shows.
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
      // An invitation left for the owner's address is spent by the account, as at an SSO first sign-in.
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
  // An admin exists, so whatever links are left can never be used.
  if (first.kind === "ordinary") await db.delete(setupTokens);
  return REFUSED;
}

/** Null when it would not work. For its page, which never consumes it. */
export async function inviteLinkEmail(db: DbOrTx, token: string): Promise<string | null> {
  if (!passwordIsTheDoor() || !TOKEN_SHAPE.test(token)) return null;
  return (await invites.findLive(db, token))?.email ?? null;
}

/**
 * The invitation is marked used in the same UPDATE that finds it, so it works once. An address that has an
 * account by now (any kind, an agent's included) is refused, and the invitation is spent with it.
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
 * The caller has already checked for an admin and asked `peopleChangeRefusal`. Any role but a known one is
 * a member, so a typo cannot mint an admin. With no sign-in provider `link` is the invitation's own link;
 * everywhere else it is the plain sign-in page, because `claimInviteForEmail` claims by email when the
 * invited address first signs in.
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
