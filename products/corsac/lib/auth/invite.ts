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

/** The suite's invitation store (`@codefox/shared/auth/invite-store`) over Corsac's `user_invites`. */
const invites = createInviteStore({ table: userInvites });

/** The invited email already has an account — the invite is left un-burned. */
export class DuplicateUserError extends Error {
  constructor(email: string) {
    super(`An account already exists for ${email}`);
  }
}

/**
 * Returns the RAW invite token (the caller emails it); only sha256 stored.
 * `adminId` is null for an invitation Codefox Admin sent (migration 0025).
 *
 * A new invitation replaces any live one for the address, as the People page
 * promises: otherwise an invitation re-sent as a member left the earlier admin
 * link working beside it.
 */
export async function createInvite(
  db: DbOrTx,
  adminId: string | null,
  email: string,
  role: Role = "member",
): Promise<string> {
  // An invitation is mail to an address that is not the sender's: never on the playground.
  refuseOnPlayground("Inviting people");
  await invites.revoke(db, addressIs(email.trim().toLowerCase()));
  const { token } = await invites.issue(db, {
    ttlMs: LINK_TTL_MS.corsacInvite, // 7d
    values: { id: newId("inv"), email, role, invitedBy: adminId },
  });
  return token;
}

/**
 * Codefox Admin's "invite this person" (`POST /api/admin/members`).
 *
 * One person per email: an existing account — active or switched off — is
 * reported and left exactly as it is. Its role is Corsac's to decide on the
 * People page, and a deactivated account is never quietly switched back on.
 * Otherwise any live invitation for the address is replaced by one carrying
 * this role, which the person's first central sign-in claims
 * (`findOrCreateSsoUser`). Nothing is emailed — they sign in through Admin — and
 * no `users` row is made, so an invited admin never counts toward the
 * last-admin rule.
 *
 * An agent is the exception, because it never signs in to claim anything: its
 * row is made here and now (`provisionAgent`) and the answer is `created`.
 * Fennec's rule: an agent invitation is answered `exists` only when the row at
 * that address is itself an agent, and a person's row is `conflict`, left
 * alone. Reporting it would have Admin link the agent to that person, and the
 * agent's key would then act as them, with their role.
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

/** An agent invitation that met a person's address: nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** What an agent is called when Admin sent no name for it: a neutral word, not a vendor's. */
export const DEFAULT_AGENT_NAME = "Agent";

/**
 * Create the agent's user row: no password, no invitation, `kind: "agent"`.
 *
 * Always a `member`, whatever Admin asked for: an admin agent would count
 * toward the last-admin rule, and the CHECK in 0033 refuses one anyway. When
 * the request said otherwise the admin event records what was asked and that
 * it was clamped. The owner is recorded only when `ownerAppUserId` names a
 * person Corsac has; it is optional here (an agent works without one), so an
 * id Corsac does not know is dropped rather than refused. Any live invitation
 * for the address is revoked, so no mailbox can claim the agent's address
 * later. Two invitations racing meet the unique email: the loser reports the
 * winner's row as `exists`, or `conflict` when a person's first sign-in won.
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
 * The role a signing-in address was invited as, consumed in the same breath.
 *
 * Called from `findOrCreateSsoUser` for a first sign-in. Every live invitation
 * for the address is marked used in one statement — the account now exists, so
 * none of them could be accepted anyway — and the most recent one's role is
 * returned. The row locks that UPDATE takes are what stop two concurrent first
 * sign-ins both claiming one admin invitation. Null for an address nobody
 * invited, which leaves provisioning exactly as it was.
 */
export async function claimInviteForEmail(db: DbOrTx, email: string): Promise<Role | null> {
  const claimed = await invites.claim(db, addressIs(email.trim().toLowerCase()));
  claimed.sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime());
  return claimed[0]?.role ?? null;
}

/** The invitations written for an address already trimmed and lowercased. */
const addressIs = (email: string) => sql`lower(${userInvites.email}) = ${email}`;

/**
 * Withdraw a live invitation. Idempotent — revoking a dead one does nothing,
 * because an admin who clicks Revoke twice has got what they wanted both times.
 */
export async function revokeInvite(db: DbOrTx, inviteId: string): Promise<void> {
  await invites.revoke(db, eq(userInvites.id, inviteId));
}

/**
 * Single-use: resolve the live invite, refuse duplicate emails WITHOUT
 * burning it (DuplicateUserError), then one conditional UPDATE claims it
 * and the account is created for the invited email, with the role the
 * invitation carried (migration 0016). Null when the token is unknown,
 * expired, revoked, or already used. Callers wrap the whole call in
 * db.transaction so claim + insert commit together.
 */
export async function consumeInvite(
  db: DbOrTx,
  token: string,
  { name, password }: { name: string; password: string },
): Promise<User | null> {
  assertPasswordPolicy(password); // before any claim — a rejected password never burns the invite
  const invite = await invites.findLive(db, token);
  if (!invite) return null;
  const [existing] = await db
    .select({ id: users.id, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${invite.email})`);
  // An agent's address is never an account anyone can claim (0033), whatever
  // case the invitation spelled it in.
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
