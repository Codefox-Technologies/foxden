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
 * Fennec's People domain — the half `modules/auth/service.ts` never had.
 *
 * `service.ts` owns authentication: passwords, sessions, SSO provisioning. What
 * it did not own is *membership*: there was no way to promote anybody (the seed
 * made one admin and every later account was a member forever), no way to
 * invite anybody, and `setUserDisabled` would happily switch off the last
 * administrator and lock the workspace out of its own settings.
 *
 * Corsac has enforced the last-admin rule since it shipped. Rather than write a
 * second implementation of it here, the *decisions* come from
 * `@codefox/shared/access` and this module owns only the Postgres.
 *
 * **Concurrency.** Corsac serializes on `pg_advisory_xact_lock` and explains
 * why a row lock is the wrong tool: two admins demoting each other would each
 * hold a lock on the other's row and deadlock, whereas one advisory lock has a
 * single contention point so the loser simply waits, re-counts, and gets a
 * clean refusal. The same reasoning applies here and the same device is used —
 * with the same key derivation, so the two products behave identically under
 * load as well as under test.
 */

// App-wide advisory lock for membership changes. A different constant from
// Corsac's on purpose: these are different databases, and a shared number would
// only invite somebody to assume they coordinate. `findOrCreateSsoUser` takes it
// too, before it makes an instance's first admin.
export const MEMBERSHIP_LOCK_KEY = 601_774_318;

/** How long an invitation stays live. Matches Arctic and Corsac. */
const INVITE_TTL_DAYS = linkTtlDays("fennecInvite");

export interface FennecMember extends Member {
  /** `agent` for the company's always-on agent, which never signs in. Display only. */
  kind: "person" | "agent";
  /** Sees the team's numbers and records (migration 0206, PLAT-07). Fennec's own, beside the suite's role. */
  seesTeam: boolean;
  disabledAt: Date | null;
  createdAt: Date;
}

/** The suite's refusal (`.reason`: `last-admin`, `not-found`), re-exported so callers import it from here as before. */
export { MembershipError };

/**
 * The agent's role is fixed at `member`, refused with the suite's
 * `AgentAdminError` (`@codefox/shared/access`) in Fennec's words. Fennec's rule
 * is stricter than the suite's (which refuses only promotion): any change to
 * the agent's role is refused, so callers catch this one class for both.
 */
export { AgentAdminError };
const AGENT_ROLE_WORDS = "The company's agent is always a member; its role cannot be changed.";

/** Everyone with an account, oldest first — the same order the other two use. */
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
 * The account a setting names by sign-in email, if that is somebody active.
 * Null for a blank address, for nobody by it, and for somebody who has left —
 * a setting outlives the person it names, so a stale one reads as nobody and
 * the caller's own fallback (the shared queue, the admins) takes over.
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

/** Live invitations: neither used, nor revoked, nor past their date. */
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

/**
 * The snapshot the shared predicates read. Members only — an invited admin who
 * has never signed in must not count toward the last-admin tally, or an org
 * could demote its only working administrator on the strength of an unaccepted
 * email.
 */
function snapshot(rows: FennecMember[]): Member[] {
  return rows.map(({ id, email, name, role, status, kind }) => ({ id, email, name, role, status, kind }));
}

/**
 * Promote or demote. Refused when it would leave nobody able to administer the
 * workspace.
 *
 * Self-demotion is allowed once a second admin exists — an admin with a
 * colleague may hand in their own badge, and blocking that is paternalism
 * rather than safety.
 *
 * The agent's role never changes (`AgentAdminError`): promoted, it would reach
 * every admin-only MCP tool and count toward the last-admin rule.
 */
export async function setMemberRole(
  db: DbOrTx,
  actorId: string | null,
  userId: string,
  role: Role,
): Promise<void> {
  await db.transaction(async (tx) => {
    // `changeRoleLocked` takes the lock first, then reads: reading before
    // locking would answer the last-admin question against a snapshot another
    // transaction is about to invalidate. Unchanged writes nothing, no audit.
    await changeRoleLocked(
      {
        lock: async () => {
          await tx.execute(sql`select pg_advisory_xact_lock(${MEMBERSHIP_LOCK_KEY})`);
        },
        members: async () => {
          const members = await listMembers(tx);
          // Stricter than the suite's rule (which refuses only promotion): any
          // change to the agent's role, even to `member`, is refused.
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
      // The suite's agent refusal, in Fennec's words: callers see one sentence.
      throw e instanceof AgentAdminError ? new AgentAdminError(AGENT_ROLE_WORDS) : e;
    });
  });
}

/**
 * Let a member see the team's numbers and records, or stop it (PLAT-07; Corwin):
 * a manager. Fennec's own permission beside the suite's role, so it
 * needs no last-admin rule: an admin sees the team whatever this says, and it
 * gives no setup. Audited like a role change; unchanged writes nothing.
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

/** Whether this account sees the team (an MCP key's owner, read per call). False for nobody by that id. */
export async function userSeesTeam(db: DbOrTx, userId: string): Promise<boolean> {
  const [row] = await db.select({ role: users.role, seesTeam: users.seesTeam }).from(users).where(eq(users.id, userId)).limit(1);
  return row ? seesTeam(row) : false;
}

/**
 * Switch an account off, or back on.
 *
 * `service.ts#setUserDisabled` already deleted the user's sessions — the flag
 * alone would leave a browser session opened before the switch still working.
 * What it did not do is refuse the last admin, which is the same hole demotion
 * has, through the other door.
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
      // No Fennec actor: Codefox Admin's grant switched them back on (`people-from-admin.ts`).
      ...(actorId === null ? { after: viaAdmin(actorId) } : {}),
    });
  });
}

/**
 * Invite somebody, with their role decided now.
 *
 * Returns the raw token exactly once; only its HMAC is stored. Re-inviting a
 * live address replaces the outstanding invitation rather than erroring —
 * clicking invite twice means "send it again", and the partial unique index
 * would otherwise surface that as an unexplained constraint violation.
 *
 * `actorId` is null when Codefox Admin sent the invitation
 * (`receiveMemberInvitation`): there is no Fennec user behind it, so the audit
 * row carries no actor and says `via: "codefox-admin"` instead. `seesTeam` is
 * Admin's manager (a member who sees the team); Fennec's own form has none.
 */
export async function inviteMember(
  db: DbOrTx,
  actorId: string | null,
  input: { email: string; role: Role; seesTeam?: boolean },
): Promise<{ id: string; token: string }> {
  // A playground install has one person in it, the visitor (config/playground.ts).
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

/** How the audit trail names Codefox Admin, which has no row in `users`. */
const CODEFOX_ADMIN_ACTOR = "codefox-admin";

/** A change with no Fennec actor is Codefox Admin's: an invitation it sent, or a role it granted (`modules/access/people-from-admin.ts`). */
function viaAdmin(actorId: string | null): { via?: string } {
  return actorId === null ? { via: CODEFOX_ADMIN_ACTOR } : {};
}

/**
 * Codefox Admin's "invite this person" (`POST /api/admin/members`).
 *
 * One person per email: an existing account — active or switched off — is
 * reported and left exactly as it is. Its role is Fennec's to decide on the
 * People page, and a deactivated account is never quietly switched back on.
 * Otherwise the live invitation is created or replaced, and the role applies
 * when the person first signs in (`claimInviteForEmail`). No `users` row is
 * made here, so an invited admin never counts toward the last-admin rule.
 *
 * An agent is the exception, because it never signs in to claim anything: its
 * row is made here and now (`provisionAgent`) and the answer is `created`. An
 * agent invitation is answered `exists` only when the row at that address is
 * itself an agent. A person's row is answered `conflict` and left alone:
 * reporting it would have Admin link the agent to that person, and the agent's
 * key would then act as them, with their role.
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

/** An agent invitation that met a person's address: nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** What an agent is called when Admin sent no name for it: a neutral word, not a vendor's (INT-06, Day 8). */
export const DEFAULT_AGENT_NAME = "Agent";

/** The active agents' names, for the copilot to call them what the team does (INT-06, Day 8). */
export async function activeAgentNames(db: DbOrTx): Promise<string[]> {
  const rows = await db
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.kind, "agent"), isNull(users.disabledAt)))
    .orderBy(asc(users.createdAt));
  return rows.map((r) => r.name?.trim() ?? "").filter(Boolean);
}

/**
 * Create the agent's user row: no password, no invitation, `kind: "agent"`.
 *
 * Always a `member`, whatever Admin asked for. An agent that held `admin` would
 * count toward the last-admin rule and reach the admin-only MCP tools; when the
 * request said otherwise the audit row records what was asked and that it was
 * clamped. Two invitations for the same agent racing each other meet the
 * unique email: the loser reports the winner's row as `exists`, and a person's
 * row that won the race (a first sign-in in between) is a `conflict`.
 * Exported for the race test; `receiveMemberInvitation` is the way in.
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

/** Withdraw a live invitation. Idempotent — revoking a dead one does nothing. */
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
 * The role a signing-in address was invited as (and whether it sees the team,
 * for Admin's manager), consumed in the same breath.
 *
 * Called from `findOrCreateSsoUser`. Returns null for the ordinary case — an
 * address nobody invited — which keeps auto-provisioning exactly as it was.
 * Marking the invitation used inside the same transaction as the read is what
 * stops two concurrent first sign-ins both claiming an admin invitation.
 */
export async function claimInviteForEmail(db: DbOrTx, email: string): Promise<{ role: Role; seesTeam: boolean } | null> {
  const wanted = email.trim().toLowerCase();
  const [claimed] = await invites.claim(db, sql`lower(${userInvites.email}) = ${wanted}`);
  return claimed ? { role: claimed.role, seesTeam: claimed.seesTeam } : null;
}
