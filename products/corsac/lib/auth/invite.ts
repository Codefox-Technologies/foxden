import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { userInvites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Role } from "@codefox/shared/access";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import type { User } from "./bootstrap";
import { AgentCannotSignInError, recordAdminEvent } from "./agents";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { LINK_TTL_MS } from "@codefox/shared/auth/link-token.ts";
import { createInviteStore } from "@codefox/shared/auth/invite-store.ts";
import { refuseOnPlayground } from "@/lib/playground";

const invites = createInviteStore({ table: userInvites });

/** The invite is left unused. */
export class DuplicateUserError extends Error {
  constructor(email: string) {
    super(`An account already exists for ${email}`);
  }
}

/**
 * Returns the raw token (the caller emails it); only its sha256 is stored. `adminId` is null for an invitation
 * Codefox Admin sent. A new invitation replaces any live one for the address, or an earlier admin link would
 * keep working beside a later member one.
 */
export async function createInvite(
  db: DbOrTx,
  adminId: string | null,
  email: string,
  role: Role = "member",
): Promise<string> {
  // An invitation is mail to somebody else's address: never on the playground.
  refuseOnPlayground("Inviting people");
  await invites.revoke(db, addressIs(email.trim().toLowerCase()));
  const { token } = await invites.issue(db, {
    ttlMs: LINK_TTL_MS.corsacInvite, // 7d
    values: { id: newId("inv"), email, role, invitedBy: adminId },
  });
  return token;
}

/**
 * An existing account, active or switched off, is reported and left exactly as it is: its role is not changed
 * and it is never quietly switched back on. Otherwise a live invitation is replaced by one with this role,
 * which the first central sign-in claims (`findOrCreateSsoUser`). Nothing is emailed and no `users` row is
 * made, so an invited admin never counts toward the last-admin rule.
 * An agent never signs in, so its row is made now (`provisionAgent`). A person's row at its address is
 * `conflict`, never `exists`: Admin would link the agent to that person, and its key would act as them.
 */
export async function receiveMemberInvitation(
  db: DbOrTx,
  input: {
    email: string;
    role: Role;
    kind?: "person" | "agent";
    name?: string | null;
    ownerAppUserId?: string;
  },
): Promise<MemberInvitationResult> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db
    .select({ id: users.id, deactivatedAt: users.deactivatedAt, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: existing.id, deactivated: existing.deactivatedAt !== null };
  }
  if (input.kind === "agent") {
    return provisionAgent(db, { email, role: input.role, name: input.name ?? null, ownerAppUserId: input.ownerAppUserId });
  }
  await db.transaction(async (tx) => {
    await invites.revoke(tx, addressIs(email));
    await createInvite(tx, null, email, input.role);
  });
  return { status: "invited", externalUserId: null };
}

/** Nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** A neutral word, for when Admin sent no name. */
const DEFAULT_AGENT_NAME = "Agent";

/**
 * Always a `member`, whatever Admin asked for: an admin agent would count toward the last-admin rule. The
 * admin event records what was asked and that it was clamped. An `ownerAppUserId` Corsac does not know is
 * dropped, not refused. Any live invitation for the address is revoked, so no mailbox can claim the agent's
 * address later.
 * Two racing invitations meet the unique email: the loser reports the winner's row as `exists`, or `conflict`
 * when it is a person's.
 */
export async function provisionAgent(
  db: DbOrTx,
  input: { email: string; role: Role; name: string | null; ownerAppUserId?: string; via?: string },
): Promise<MemberInvitationResult> {
  const { email } = input;
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  const role: Role = "member";
  return db.transaction(async (tx) => {
    const [owner] = input.ownerAppUserId
      ? await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, input.ownerAppUserId), eq(users.kind, "person")))
          .limit(1)
      : [];
    const [made] = await tx
      .insert(users)
      .values({ id: newId("usr"), email, name, role, kind: "agent", ownerUserId: owner?.id ?? null })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!made) {
      const [winner] = await tx
        .select({ id: users.id, deactivatedAt: users.deactivatedAt, kind: users.kind })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (winner!.kind !== "agent") return AGENT_CONFLICT;
      return { status: "exists", externalUserId: winner!.id, deactivated: winner!.deactivatedAt !== null };
    }
    await invites.revoke(tx, addressIs(email));
    await recordAdminEvent(tx, {
      actorUserId: null,
      action: "user.agent_provisioned",
      subjectId: made.id,
      detail: {
        email,
        role,
        ...(owner ? { ownerUserId: owner.id } : {}),
        ...(input.role !== role ? { requestedRole: input.role, clamped: true } : {}),
        ...(input.via ? { via: input.via } : {}),
      },
    });
    return { status: "created", externalUserId: made.id };
  });
}

/**
 * Every live invitation for the address is marked used in one statement, and the most recent one's role is
 * returned. The row locks of that UPDATE stop two concurrent first sign-ins both claiming one admin
 * invitation. Null for an address nobody invited.
 */
export async function claimInviteForEmail(db: DbOrTx, email: string): Promise<Role | null> {
  const claimed = await invites.claim(db, addressIs(email.trim().toLowerCase()));
  claimed.sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime());
  return claimed[0]?.role ?? null;
}

/** The address must already be trimmed and lowercased. */
const addressIs = (email: string) => sql`lower(${userInvites.email}) = ${email}`;

/** Idempotent: revoking a dead one does nothing. */
export async function revokeInvite(db: DbOrTx, inviteId: string): Promise<void> {
  await invites.revoke(db, eq(userInvites.id, inviteId));
}

/**
 * Single-use. A duplicate email is refused without using up the invite (DuplicateUserError); then one
 * conditional UPDATE claims it. Null when the token is unknown, expired, revoked or already used. Callers wrap
 * the whole call in db.transaction, so claim and insert commit together.
 */
export async function consumeInvite(
  db: DbOrTx,
  token: string,
  { name, password }: { name: string; password: string },
): Promise<User | null> {
  assertPasswordPolicy(password); // before any claim: a rejected password never burns the invite
  const invite = await invites.findLive(db, token);
  if (!invite) return null;
  const [existing] = await db
    .select({ id: users.id, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${invite.email})`);
  // An agent's address is never an account anyone can claim, whatever case the invitation spelled it in.
  if (existing?.kind === "agent") throw new AgentCannotSignInError();
  if (existing) throw new DuplicateUserError(invite.email);
  const [claimed] = await invites.claim(db, eq(userInvites.id, invite.id));
  if (!claimed) return null; // lost a concurrent claim race
  // The account now exists, so no other invitation for the address can be accepted: withdraw them.
  await invites.revoke(db, addressIs(claimed.email.trim().toLowerCase()));
  const [user] = await db
    .insert(users)
    .values({
      id: newId("usr"),
      email: claimed.email,
      name,
      passwordHash: await hashPassword(password),
      role: claimed.role,
    })
    .returning();
  return user;
}
