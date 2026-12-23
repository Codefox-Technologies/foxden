import "server-only";
import { newPersonId } from "./ids";
import { randomBytes } from "node:crypto";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import {
  canSetActive,
  changeRoleLocked,
  memberStatus,
  membershipErrorFor,
  MembershipError,
  type Member,
  type Role,
} from "@codefox/shared/access";
import { linkTtlDays } from "@codefox/shared/auth/link-token.ts";
import type { MemberInvitationResult } from "@codefox/shared/contracts/provision.ts";
import type { TransactionSql } from "postgres";
import { getDb, type Sql } from "./db";
import { InvitationRefused, invitationRefusal } from "./email-domains";

/**
 * The rules are `@codefox/shared/access`'s; only the storage is here. Role and status changes take a per-org
 * advisory lock before the read (`lockOrgMembership`), or two transactions could each see "two admins", demote
 * a different one, and leave an org with none.
 */

export interface ArcticMember extends Member {
  image?: string | null;
  createdAt: string;
  lastLogin: string | null;
}

export interface PendingInvite {
  id: string;
  email: string;
  role: Role;
  invitedBy: string | null;
  expiresAt: string;
  createdAt: string;
}

/** Long enough to survive a holiday. */
export const INVITE_TTL_DAYS = linkTtlDays("arcticInvite");

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: string;
  kind: string;
  created_at: string;
  last_login: string | null;
  deactivated_at: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function toMember(r: UserRow): ArcticMember {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    image: r.image,
    // The column is free text: anything not exactly "admin" is a member, so an unknown value never gives more.
    role: r.role === "admin" ? "admin" : "member",
    status: memberStatus({ deactivatedAt: r.deactivated_at }),
    createdAt: r.created_at,
    lastLogin: r.last_login,
  };
}

/**
 * Oldest first, so the founder is at the top. Pending invitations are a separate list: an invitation is about
 * an address, not a person who can sign in, and would make the count wrong.
 */
export async function listMembers(orgId: string): Promise<ArcticMember[]> {
  const db = getDb();
  if (!db) return [];
  return readMembers(db, orgId);
}

async function readMembers(db: Sql | TransactionSql, orgId: string): Promise<ArcticMember[]> {
  return (await readUserRows(db, orgId)).map(toMember);
}

async function readUserRows(db: Sql | TransactionSql, orgId: string): Promise<UserRow[]> {
  return db<UserRow[]>`
    select id, email, name, image, role, kind, created_at, last_login, deactivated_at
      from users where org_id = ${orgId} order by created_at asc`;
}

/** Until the transaction ends. The key space is Arctic's own, so it cannot collide with the schema lock. */
async function lockOrgMembership(tx: TransactionSql, orgId: string): Promise<void> {
  await tx`select pg_advisory_xact_lock(7301990, hashtext(${orgId}))`;
}

/** Neither used, revoked nor expired. */
export async function listPendingInvites(orgId: string): Promise<PendingInvite[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db<
    Array<{
      id: string;
      email: string;
      role: string;
      invited_by: string | null;
      expires_at: string;
      created_at: string;
    }>
  >`
    select id, email, role, invited_by, expires_at, created_at
      from user_invites
     where org_id = ${orgId} and used_at is null and revoked_at is null and expires_at > ${nowIso()}
     order by expires_at asc`;
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role === "admin" ? "admin" : "member",
    invitedBy: r.invited_by,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }));
}

/**
 * For the shared rules. `kind` is read because `canChangeRole` refuses to make an agent an admin. Never with
 * invitations in it: an invited admin who has never signed in must not count.
 */
async function memberSnapshot(db: Sql | TransactionSql, orgId: string): Promise<Member[]> {
  return (await readUserRows(db, orgId)).map((r) => {
    const { id, email, name, role, status } = toMember(r);
    return { id, email, name, role, status, kind: r.kind === "agent" ? "agent" : "person" };
  });
}

export { MembershipError };

/**
 * Refused when it would leave no active admin (`LastAdminError`) or make an agent an admin
 * (`AgentAdminError`): one would reach every admin-only tool. When the role is already right, nothing is
 * written.
 */
export async function setMemberRole(orgId: string, userId: string, role: Role): Promise<ArcticMember> {
  const db = getDb();
  if (!db) throw new Error("setMemberRole requires a database");
  return db.begin(async (tx) => {
    // Read again inside the transaction: another admin may have been demoted since the caller looked.
    await changeRoleLocked(
      {
        lock: () => lockOrgMembership(tx, orgId),
        members: () => memberSnapshot(tx, orgId),
        write: async (_target, next) => {
          await tx`update users set role = ${next} where id = ${userId} and org_id = ${orgId}`;
        },
      },
      userId,
      role,
    );
    return requireMember(tx, orgId, userId);
  }) as Promise<ArcticMember>;
}

/**
 * Only a switch: deleting a user would take their meetings with them. Sessions are JWTs with no row to delete,
 * so `getSessionCtx` refuses a deactivated user on every request.
 */
export async function setMemberActive(
  orgId: string,
  userId: string,
  active: boolean,
): Promise<ArcticMember> {
  const db = getDb();
  if (!db) throw new Error("setMemberActive requires a database");
  return db.begin(async (tx) => {
    await lockOrgMembership(tx, orgId);
    const verdict = canSetActive(await memberSnapshot(tx, orgId), userId, active);
    if (!verdict.allowed) {
      if (verdict.reason === "no-op") return requireMember(tx, orgId, userId);
      throw membershipErrorFor(verdict.reason ?? "not-found");
    }
    await tx`update users set deactivated_at = ${active ? null : nowIso()}
              where id = ${userId} and org_id = ${orgId}`;
    return requireMember(tx, orgId, userId);
  }) as Promise<ArcticMember>;
}

async function requireMember(db: Sql | TransactionSql, orgId: string, userId: string): Promise<ArcticMember> {
  const found = (await readMembers(db, orgId)).find((m) => m.id === userId);
  if (!found) throw new MembershipError("not-found");
  return found;
}

/**
 * Returns the raw token exactly once: only its digest is stored. Refuses an address no door here would let in,
 * before anything is written. Inviting again replaces the live invitation, because it means "send it again".
 */
export async function inviteMember(input: {
  orgId: string;
  email: string;
  role: Role;
  invitedBy: string | null;
}): Promise<{ invite: PendingInvite; token: string }> {
  const db = getDb();
  if (!db) throw new Error("inviteMember requires a database");
  const email = input.email.trim().toLowerCase();
  if (!email.includes("@")) throw new Error("invite requires an email address");
  // The rule every door applies (`addressAdmitted`).
  const refused = invitationRefusal(email);
  if (refused) throw new InvitationRefused(refused);

  const token = randomBytes(32).toString("base64url");
  const id = newPersonId("inv");
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();

  await db.begin(async (tx) => {
    await tx`
      update user_invites set revoked_at = ${nowIso()}
       where org_id = ${input.orgId} and lower(email) = ${email} and used_at is null and revoked_at is null`;
    await tx`
      insert into user_invites (id, org_id, email, role, token_hash, invited_by, expires_at)
      values (${id}, ${input.orgId}, ${email}, ${input.role}, ${sha256Hex(token)}, ${input.invitedBy}, ${expiresAt})`;
  });

  const invite = (await listPendingInvites(input.orgId)).find((i) => i.id === id);
  if (!invite) throw new Error("invite was written but could not be read back");
  return { invite, token };
}

/**
 * An existing account anywhere is reported and left as it is: its role is Arctic's, and a deactivated one is
 * never switched back on. Otherwise the invitation is made or replaced, with no `users` row, so an invited
 * admin never counts toward the last-admin rule.
 * An agent never signs in, so its row is made now. An agent invitation that meets a person's row answers
 * `conflict`: reporting it would link the agent to that person, and its token would act as them.
 */
export async function receiveMemberInvitation(input: {
  orgId: string;
  email: string;
  role: Role;
  name?: string | null;
  kind?: "person" | "agent";
}): Promise<MemberInvitationResult> {
  const db = getDb();
  if (!db) throw new Error("receiveMemberInvitation requires a database");
  const email = input.email.trim().toLowerCase();
  const [existing] = await db<{ id: string; deactivated_at: string | null; kind: string }[]>`
    select id, deactivated_at, kind from users where lower(email) = ${email} limit 1`;
  if (existing) {
    if (input.kind === "agent" && existing.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: existing.id, deactivated: existing.deactivated_at !== null };
  }
  if (input.kind === "agent") {
    return provisionAgent(db, { orgId: input.orgId, email, name: input.name ?? null });
  }
  await inviteMember({ orgId: input.orgId, email, role: input.role, invitedBy: null });
  return { status: "invited", externalUserId: null };
}

/** Nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

const DEFAULT_AGENT_NAME = "Codefox agent";

/**
 * Always a `member`, whatever Admin asked for: an admin agent would count toward the last-admin rule and reach
 * the admin-only tools. The caller ensures the org row. Of two racing invitations the loser reports the
 * winner's row as `exists`; a person's row that won is a `conflict`.
 */
export async function provisionAgent(
  db: Sql,
  input: { orgId: string; email: string; name: string | null },
): Promise<MemberInvitationResult> {
  const { orgId, email } = input;
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  return db.begin(async (tx) => {
    const id = newPersonId("usr");
    const [made] = await tx<{ id: string }[]>`
      insert into users (id, email, name, org_id, role, kind)
      values (${id}, ${email}, ${name}, ${orgId}, 'member', 'agent')
      on conflict (email) do nothing
      returning id`;
    if (made) return { status: "created", externalUserId: made.id };
    const [winner] = await tx<{ id: string; deactivated_at: string | null; kind: string }[]>`
      select id, deactivated_at, kind from users where email = ${email} limit 1`;
    if (winner!.kind !== "agent") return AGENT_CONFLICT;
    return { status: "exists", externalUserId: winner!.id, deactivated: winner!.deactivated_at !== null };
  }) as Promise<MemberInvitationResult>;
}

/** Idempotent. */
export async function revokeInvite(orgId: string, inviteId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    update user_invites set revoked_at = ${nowIso()}
     where id = ${inviteId} and org_id = ${orgId} and used_at is null and revoked_at is null`;
}

/**
 * Finds the invitation and marks it used in one statement, so two sign-ins at once cannot both claim it. Null
 * when there is none, the usual case.
 */
export async function claimInviteForEmail(orgId: string, email: string): Promise<Role | null> {
  const db = getDb();
  if (!db) return null;
  const wanted = email.trim().toLowerCase();
  const now = nowIso();
  const [row] = await db<{ role: string }[]>`
    update user_invites set used_at = ${now}
     where id = (select id from user_invites
                  where org_id = ${orgId} and lower(email) = ${wanted}
                    and used_at is null and revoked_at is null and expires_at > ${now}
                  order by expires_at desc limit 1)
       and used_at is null and revoked_at is null
    returning role`;
  if (!row) return null;
  return row.role === "admin" ? "admin" : "member";
}

/**
 * Only for invite-only admission, where the invitation is the way in and may be filed under any org. Open
 * admission keeps the per-org claim, or one org's admin could pull a stranger out of another org's domain.
 */
export async function claimLiveInviteAnyOrg(
  tx: TransactionSql,
  email: string,
): Promise<{ orgId: string; role: Role } | null> {
  const wanted = email.trim().toLowerCase();
  const now = nowIso();
  const [row] = await tx<{ org_id: string; role: string }[]>`
    update user_invites set used_at = ${now}
     where id = (select id from user_invites
                  where lower(email) = ${wanted}
                    and used_at is null and revoked_at is null and expires_at > ${now}
                  order by expires_at desc limit 1)
       and used_at is null and revoked_at is null
    returning org_id, role`;
  if (!row) return null;
  return { orgId: row.org_id, role: row.role === "admin" ? "admin" : "member" };
}

/**
 * Asked on every request. False without a database, and for an unknown id, which the caller refuses for
 * another reason.
 */
export async function isDeactivated(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const [row] = await db<{ deactivated_at: string | null }[]>`
    select deactivated_at from users where id = ${userId} limit 1`;
  return !!row?.deactivated_at;
}

/**
 * `admitIdentity` refuses any sign-in at such an address: whoever controls the mailbox must not become the
 * agent, nor rewrite its row.
 */
export async function isAgentAddress(email: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const [row] = await db<{ kind: string }[]>`
    select kind from users where lower(email) = ${email.trim().toLowerCase()} limit 1`;
  return row?.kind === "agent";
}
