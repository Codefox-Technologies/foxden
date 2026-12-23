import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import {
  AgentAdminError,
  MembershipError,
  canSetActive,
  changeRoleLocked,
  memberStatus,
  membershipErrorFor,
  type Member,
  type Role,
} from "@codefox/shared/access";
import { linkTtlDays } from "@codefox/shared/auth/link-token";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { authSessions, userInvites, users } from "@/db/schema";
import { env } from "@/config/env";
import { offOnPlayground } from "@/config/playground";
import { writeAudit } from "@/modules/activities/service";
import { invites } from "./invites";
import { seesTeam } from "./sees-team";

/**
 * Membership decisions come from `@codefox/shared/access`; this module owns the Postgres. Changes
 * serialize on one advisory lock, not row locks: two admins demoting each other would each hold the
 * other's row and deadlock, where here the loser waits, re-counts and is refused.
 */

// `findOrCreateSsoUser` takes this lock too, before it makes an instance's first admin.
export const MEMBERSHIP_LOCK_KEY = 601_774_318;

const INVITE_TTL_DAYS = linkTtlDays("fennecInvite");

export interface FennecMember extends Member {
  /** `agent` is the company's always-on agent, which never signs in. */
  kind: "person" | "agent";
  /** Fennec's own permission, beside the suite's role. */
  seesTeam: boolean;
  disabledAt: Date | null;
  createdAt: Date;
}

/** `.reason` is `last-admin` or `not-found`. */
export { MembershipError };

/** Any change to the agent's role is refused, stricter than the suite, which refuses only promotion. */
export { AgentAdminError };
const AGENT_ROLE_WORDS = "The company's agent is always a member; its role cannot be changed.";

export async function listMembers(db: DbOrTx): Promise<FennecMember[]> {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      kind: users.kind,
      seesTeam: users.seesTeam,
      disabledAt: users.disabledAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt));
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    kind: r.kind,
    seesTeam: r.seesTeam,
    status: memberStatus({ disabledAt: r.disabledAt }),
    disabledAt: r.disabledAt,
    createdAt: r.createdAt,
  }));
}

/**
 * Null for a blank address, for nobody by it, and for somebody who has left: a setting outlives the person
 * it names, so the caller's own fallback takes over.
 */
export async function activeUserIdByEmail(db: DbOrTx, address: string): Promise<string | null> {
  if (!address) return null;
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${address.toLowerCase()}`, isNull(users.disabledAt)))
    .limit(1);
  return user?.id ?? null;
}

export async function listPendingInvites(db: DbOrTx) {
  return db
    .select({
      id: userInvites.id,
      email: userInvites.email,
      role: userInvites.role,
      expiresAt: userInvites.expiresAt,
      createdAt: userInvites.createdAt,
    })
    .from(userInvites)
    .where(invites.live() as SQL)
    .orderBy(asc(userInvites.expiresAt));
}

/** Members only: an invited admin who has never signed in must not count toward the last-admin tally. */
function snapshot(rows: FennecMember[]): Member[] {
  return rows.map(({ id, email, name, role, status, kind }) => ({ id, email, name, role, status, kind }));
}

/**
 * Refused when it would leave no admin. Self-demotion is allowed once a second admin exists. The agent's
 * role never changes: promoted, it would reach every admin-only tool and count toward the last-admin rule.
 */
export async function setMemberRole(
  db: DbOrTx,
  actorId: string | null,
  userId: string,
  role: Role,
): Promise<void> {
  await db.transaction(async (tx) => {
    // `changeRoleLocked` takes the lock first, then reads: reading before locking would answer the last-admin
    // question from a stale snapshot. Unchanged writes nothing, no audit.
    await changeRoleLocked(
      {
        lock: async () => {
          await tx.execute(sql`select pg_advisory_xact_lock(${MEMBERSHIP_LOCK_KEY})`);
        },
        members: async () => {
          const members = await listMembers(tx);
          // Any change to the agent's role, even to `member`, is refused.
          if (members.find((m) => m.id === userId)?.kind === "agent") throw new AgentAdminError(AGENT_ROLE_WORDS);
          return snapshot(members);
        },
        write: async (before, next) => {
          await tx.update(users).set({ role: next }).where(eq(users.id, userId));
          await writeAudit(tx, {
            actorUserId: actorId,
            action: "user.role_changed",
            entityType: "user",
            entityId: userId,
            before: { role: before.role },
            after: { role: next, ...viaAdmin(actorId) },
          });
        },
      },
      userId,
      role,
    ).catch((e: unknown) => {
      throw e instanceof AgentAdminError ? new AgentAdminError(AGENT_ROLE_WORDS) : e;
    });
  });
}

/**
 * Needs no last-admin rule: an admin sees the team whatever this says, and it gives no setup. Audited like
 * a role change; unchanged writes nothing.
 */
export async function setMemberSeesTeam(db: DbOrTx, actorId: string | null, userId: string, on: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ seesTeam: users.seesTeam }).from(users).where(eq(users.id, userId)).for("update");
    if (!row) throw membershipErrorFor("not-found");
    if (row.seesTeam === on) return;
    await tx.update(users).set({ seesTeam: on }).where(eq(users.id, userId));
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "user.sees_team_changed",
      entityType: "user",
      entityId: userId,
      before: { seesTeam: row.seesTeam },
      after: { seesTeam: on, ...viaAdmin(actorId) },
    });
  });
}

/** False for nobody by that id. */
export async function userSeesTeam(db: DbOrTx, userId: string): Promise<boolean> {
  const [row] = await db.select({ role: users.role, seesTeam: users.seesTeam }).from(users).where(eq(users.id, userId)).limit(1);
  return row ? seesTeam(row) : false;
}

/**
 * Ends the user's sessions too: the flag alone would leave an open browser session working. Refuses the
 * last admin.
 */
export async function setMemberActive(
  db: DbOrTx,
  actorId: string | null,
  userId: string,
  active: boolean,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${MEMBERSHIP_LOCK_KEY})`);
    const verdict = canSetActive(snapshot(await listMembers(tx)), userId, active);
    if (!verdict.allowed) {
      if (verdict.reason === "no-op") return;
      throw membershipErrorFor(verdict.reason ?? "not-found");
    }
    await tx
      .update(users)
      .set({ disabledAt: active ? null : new Date() })
      .where(eq(users.id, userId));
    if (!active) await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    await writeAudit(tx, {
      actorUserId: actorId,
      action: active ? "user.enabled" : "user.disabled",
      entityType: "user",
      entityId: userId,
      // No Fennec actor: Codefox Admin did it (`people-from-admin.ts`).
      ...(actorId === null ? { after: viaAdmin(actorId) } : {}),
    });
  });
}

/**
 * Returns the raw token exactly once; only its HMAC is stored. Re-inviting a live address replaces the
 * outstanding invitation. `actorId` is null when Codefox Admin sent it, and the audit row then says `via:
 * "codefox-admin"`. `seesTeam` is Admin's manager.
 */
export async function inviteMember(
  db: DbOrTx,
  actorId: string | null,
  input: { email: string; role: Role; seesTeam?: boolean },
): Promise<{ id: string; token: string }> {
  // A playground install has one person in it, the visitor.
  if (env().PLAYGROUND_MODE === "on") throw new Error(offOnPlayground("Inviting people"));
  const seesTeam = input.role === "member" && input.seesTeam === true;
  const email = input.email.trim().toLowerCase();
  if (!email.includes("@")) throw new Error("invite requires an email address");
  const id = newId("inv");

  const token = await db.transaction(async (tx) => {
    await invites.revoke(tx, sql`lower(${userInvites.email}) = ${email}`);
    const issued = await invites.issue(tx, {
      ttlMs: INVITE_TTL_DAYS * 86_400_000,
      values: { id, email, role: input.role, seesTeam, invitedBy: actorId },
    });
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "user.invited",
      entityType: "user_invite",
      entityId: id,
      after: { email, role: input.role, ...(seesTeam ? { seesTeam } : {}), ...viaAdmin(actorId) },
    });
    return issued.token;
  });
  return { id, token };
}

/** Admin has no row in `users`. */
const CODEFOX_ADMIN_ACTOR = "codefox-admin";

function viaAdmin(actorId: string | null): { via?: string } {
  return actorId === null ? { via: CODEFOX_ADMIN_ACTOR } : {};
}

/**
 * An existing account, active or switched off, is reported and left exactly as it is: a deactivated one is
 * never quietly switched back on. No `users` row is made here, so an invited admin never counts toward the
 * last-admin rule; the role applies at first sign-in (`claimInviteForEmail`). An agent never signs in, so
 * its row is made now. An agent invitation that meets a person's address is a `conflict`, never `exists`:
 * Admin would link the agent to that person, and its key would act as them.
 */
export async function receiveMemberInvitation(
  db: DbOrTx,
  input: { email: string; role: Role; seesTeam?: boolean; name?: string | null; kind?: "person" | "agent" },
): Promise<MemberInvitationResult> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db
    .select({ id: users.id, disabledAt: users.disabledAt, kind: users.kind })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: existing.id, deactivated: existing.disabledAt !== null };
  }
  if (input.kind === "agent") return provisionAgent(db, { email, role: input.role, name: input.name ?? null });
  await inviteMember(db, null, { email, role: input.role, seesTeam: input.seesTeam });
  return { status: "invited", externalUserId: null };
}

const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** A neutral word, not a vendor's. */
export const DEFAULT_AGENT_NAME = "Agent";

/**
 * Always a `member`, whatever Admin asked for; the audit row records a clamp. An agent with `admin` would
 * count toward the last-admin rule and reach the admin-only tools. Two invitations racing meet the unique
 * email: the loser reports the winner's row as `exists`, or `conflict` when it is a person's.
 * `receiveMemberInvitation` is the way in.
 */
export async function provisionAgent(
  db: DbOrTx,
  input: { email: string; role: Role; name: string | null },
): Promise<MemberInvitationResult> {
  const { email } = input;
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  const role: Role = "member";
  return db.transaction(async (tx) => {
    const [made] = await tx
      .insert(users)
      .values({ id: newId("usr"), email, name, role, kind: "agent" })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!made) {
      const [winner] = await tx
        .select({ id: users.id, disabledAt: users.disabledAt, kind: users.kind })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (winner!.kind !== "agent") return AGENT_CONFLICT;
      return { status: "exists", externalUserId: winner!.id, deactivated: winner!.disabledAt !== null };
    }
    await writeAudit(tx, {
      actorUserId: null,
      action: "user.provisioned",
      entityType: "user",
      entityId: made.id,
      after: {
        email,
        role,
        kind: "agent",
        via: CODEFOX_ADMIN_ACTOR,
        ...(input.role !== role ? { requestedRole: input.role, clamped: true } : {}),
      },
    });
    return { status: "created", externalUserId: made.id };
  });
}

/** Idempotent. */
export async function revokeInvite(db: DbOrTx, actorId: string, inviteId: string): Promise<void> {
  const revoked = await invites.revoke(db, eq(userInvites.id, inviteId));
  if (revoked === 0) return;
  await writeAudit(db, {
    actorUserId: actorId,
    action: "user.invite_revoked",
    entityType: "user_invite",
    entityId: inviteId,
  });
}

/**
 * Null for an address nobody invited. The invitation is marked used in the same transaction as the read,
 * so two concurrent first sign-ins cannot both claim an admin invitation.
 */
export async function claimInviteForEmail(db: DbOrTx, email: string): Promise<{ role: Role; seesTeam: boolean } | null> {
  const wanted = email.trim().toLowerCase();
  const [claimed] = await invites.claim(db, sql`lower(${userInvites.email}) = ${wanted}`);
  return claimed ? { role: claimed.role, seesTeam: claimed.seesTeam } : null;
}
