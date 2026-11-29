import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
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
 * Arctic's People domain — list, invite, promote, switch off.
 *
 * **Why this file did not exist before.** Arctic had a `users` table, a `role`
 * column and an admin-gated notetaker setting, and no way whatsoever to see or
 * change any of it. Roles came from `ADMIN_EMAILS` in the environment, so
 * "make Sam an admin" meant editing a compose file and restarting the app, and
 * "Sam has left" meant nothing at all — their Google account kept working until
 * somebody remembered to remove them from Workspace. Fennec and Corsac both had
 * a Users page; Arctic was the gap.
 *
 * The *rules* are not defined here. `canChangeRole` and `canSetActive` come
 * from `@codefox/shared/access`, so the last-admin guard Corsac has enforced
 * since it shipped is the same guard, not a second implementation of the same
 * idea. What is local is the persistence: Postgres, and the concurrency device
 * that goes with it (below).
 *
 * **Concurrency.** Like Corsac, role and status changes serialize on a
 * per-org transaction-scoped advisory lock (`lockOrgMembership`). Under READ
 * COMMITTED two transactions could otherwise each read "two admins", each
 * demote a different one, and commit an org with none. The lock is taken
 * before the read, so the check and the write see the same rows.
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

/** How long an invitation stays live. Long enough to survive a holiday. */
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
    // The role column is free text, so a hand-edited row could hold
    // anything. Anything that is not exactly "admin" is a member — the same
    // fail-closed reading the visibility fold uses, and for the same reason:
    // an unrecognised value must never be the more privileged one.
    role: r.role === "admin" ? "admin" : "member",
    status: memberStatus({ deactivatedAt: r.deactivated_at }),
    createdAt: r.created_at,
    lastLogin: r.last_login,
  };
}

/**
 * Everyone with an account in the org, oldest first — the order Corsac's and
 * Fennec's tables both use, so the founder is at the top in all three.
 *
 * Pending invitations are NOT folded in here. They are a separate list because
 * they are a different kind of thing: an invitation is a fact about an email
 * address, not about a person who can sign in, and merging them would make the
 * members count wrong on every surface that reads `length`.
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

/**
 * Serialize membership mutations for one org, until the transaction ends.
 * The key space is Arctic's own (a two-int lock, class 7301990), so it cannot
 * collide with the schema lock or another product sharing the server.
 */
async function lockOrgMembership(tx: TransactionSql, orgId: string): Promise<void> {
  await tx`select pg_advisory_xact_lock(7301990, hashtext(${orgId}))`;
}

/** Live invitations: neither used, nor revoked, nor past their date. */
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
 * The list the shared predicates need: members only, reduced to the fields
 * they read. `kind` is read here and not in `listMembers`, because it is what
 * `canChangeRole` refuses an agent the admin role by. Kept separate from
 * `listMembers` so a caller cannot accidentally ask the guard a question
 * about a list that had invitations folded into it:
 * an invited admin who has never signed in must not count toward the tally.
 */
async function memberSnapshot(db: Sql | TransactionSql, orgId: string): Promise<Member[]> {
  return (await readUserRows(db, orgId)).map((r) => {
    const { id, email, name, role, status } = toMember(r);
    return { id, email, name, role, status, kind: r.kind === "agent" ? "agent" : "person" };
  });
}

/** The suite's one refusal family (`LastAdminError`, `AgentAdminError`, reason `not-found`), re-exported for the callers. */
export { MembershipError };

/**
 * Promote or demote. Refused when it would leave the org with no active admin
 * (`LastAdminError`), and when it would make an agent an admin (`AgentAdminError`):
 * an admin agent would reach every admin-only tool through the suite MCP server.
 * The order (lock, re-read, verdict, write) is `changeRoleLocked`'s.
 *
 * A no-op (the role is already what was asked for) returns without writing, so
 * nothing downstream records a change that did not happen.
 */
export async function setMemberRole(orgId: string, userId: string, role: Role): Promise<ArcticMember> {
  const db = getDb();
  if (!db) throw new Error("setMemberRole requires a database");
  return db.begin(async (tx) => {
    // Re-read inside the transaction, never from a snapshot the caller took:
    // between a page render and the click that lands here, the org's last
    // other admin may have been demoted by somebody else.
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
 * Switch an account off, or back on.
 *
 * Soft only. A user who owns meetings cannot be deleted without taking that
 * history with them, and the audit value of "who dispatched this bot" outlives
 * their employment. Their meetings, transcripts and calendar connection are
 * untouched.
 *
 * Arctic's sessions are JWTs with no server-side row, so there is nothing to
 * delete the way Corsac deletes `sessions`. Enforcement is on the read side
 * instead: `getSessionCtx` refuses a deactivated user on every request, and the
 * `jwt` callback drops the token on its next refresh. That is a stronger place
 * for it, not a weaker one — it holds however the token was obtained.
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
 * Invite somebody. Returns the raw token exactly once — it is never readable
 * again, because only its digest is stored.
 *
 * Refuses (`InvitationRefused`) an address no door of this box would let in
 * (`invitationRefusal`), before anything is written: an invitation that could
 * only be refused at acceptance is a dead link sent to a real person.
 *
 * Re-inviting an address that already has a live invitation replaces it rather
 * than erroring: the person clicking "invite" a second time means "send it
 * again", and a partial unique index would otherwise turn that into a
 * constraint violation surfaced as an unexplained failure.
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
  // The rule every door applies to this address (`addressAdmitted`), here
  // too: an invitation a door would refuse is never written.
  const refused = invitationRefusal(email);
  if (refused) throw new InvitationRefused(refused);

  const token = randomBytes(32).toString("base64url");
  const id = `inv_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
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
 * Codefox Admin's "invite this person" (`POST /api/admin/members`).
 *
 * One person per email: `users.email` is unique across every org, so an
 * existing account anywhere is reported and left exactly as it is — its role
 * is Arctic's to decide on the People page, and a deactivated account is never
 * quietly switched back on. Otherwise the live invitation in `orgId` is created
 * or replaced (`inviteMember`), and the role applies on first sign-in
 * (`claimInviteForEmail`). No `users` row is made here, so an invited admin
 * never counts toward the last-admin rule.
 *
 * An agent is the exception, because it never signs in to claim anything: its
 * row is made here and now (`provisionAgent`) and the answer is `created`. An
 * agent invitation is answered `exists` only when the row at that address is
 * itself an agent. A person's row is answered `conflict` and left alone:
 * reporting it would have Admin link the agent to that person, and the agent's
 * suite token would then act as them, with their role. Fennec's rule, the same.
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

/** An agent invitation that met a person's address: nothing created, nothing to link. */
const AGENT_CONFLICT: MemberInvitationResult = { status: "conflict", externalUserId: null };

/** What an agent is called when Admin sent no name for it. */
export const DEFAULT_AGENT_NAME = "Codefox agent";

/**
 * Create the agent's user row in `orgId`: no invitation, `kind = 'agent'`.
 *
 * Always a `member`, whatever Admin asked for, as in Fennec: an agent holding
 * `admin` would count toward the last-admin rule and reach the admin-only MCP
 * tools. The caller ensures the org row (`ensureOrg`), since an agent can be
 * the first account from its domain. Two invitations for the same agent racing each other meet
 * the unique email: the loser reports the winner's row as `exists`, and a
 * person's row that won the race (a first sign-in in between) is a `conflict`.
 * Exported for the race test; `receiveMemberInvitation` is the way in.
 */
export async function provisionAgent(
  db: Sql,
  input: { orgId: string; email: string; name: string | null },
): Promise<MemberInvitationResult> {
  const { orgId, email } = input;
  const name = input.name?.trim() || DEFAULT_AGENT_NAME;
  return db.begin(async (tx) => {
    const id = `usr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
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

/** Withdraw a live invitation. Idempotent — revoking a dead one is a no-op. */
export async function revokeInvite(orgId: string, inviteId: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db`
    update user_invites set revoked_at = ${nowIso()}
     where id = ${inviteId} and org_id = ${orgId} and used_at is null and revoked_at is null`;
}

/**
 * The role a signing-in address was invited as, consumed in the same breath.
 *
 * Arctic authenticates through Google and provisions on first sign-in, so an
 * invitation cannot *create* an account — there is no password to set. What it
 * can do is decide the role that account gets, which is the half that actually
 * needed a UI: without it every new person is a member and promoting them means
 * editing an environment variable.
 *
 * Returns null when there is no live invitation, which is the ordinary case for
 * every existing user signing in again. Finding and marking it used in one
 * statement is what stops two concurrent sign-ins both claiming an admin
 * invitation: the second blocks on the first's row lock, then re-checks
 * `used_at is null` against the committed row and matches nothing.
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
 * `claimInviteForEmail` without the org filter: the newest live invitation for
 * this address in any org, consumed in the same statement, with the org it
 * belongs to.
 *
 * Only invite-only admission (`ARCTIC_ADMISSION=members`, `admitMember` in
 * `lib/tenancy.ts`) calls this. There the invitation *is* the way in, so it has
 * to be found wherever it was filed: a workspace on `acme.com` inviting
 * `contractor@gmail.com` filed it under acme's org, and looking only in the
 * invitee's own domain's org would never find it. Open admission keeps the
 * per-org claim, so on a box shared by several orgs one admin's invitation
 * cannot pull a stranger out of another org's domain.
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
 * Is this account switched off? Read on every request via `getSessionCtx`.
 *
 * Returns false when there is no database (the derived-user fallback has no
 * row to be deactivated) and false for an unknown id — an id that resolves to
 * nobody is refused by the caller for a different reason, and answering "yes,
 * deactivated" here would make that refusal say the wrong thing.
 */
export async function isDeactivated(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const [row] = await db<{ deactivated_at: string | null }[]>`
    select deactivated_at from users where id = ${userId} limit 1`;
  return !!row?.deactivated_at;
}

/**
 * Does an agent's row hold this address? An agent never signs in, so
 * `admitIdentity` refuses any sign-in that would land on one: whoever controls
 * the mailbox must not become the agent, nor have a sign-in rewrite its row.
 */
export async function isAgentAddress(email: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const [row] = await db<{ kind: string }[]>`
    select kind from users where lower(email) = ${email.trim().toLowerCase()} limit 1`;
  return row?.kind === "agent";
}
