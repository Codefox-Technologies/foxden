import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { canSetActive, changeRoleLocked, foldPeopleFromAdmin, foldSignInRole, isRole, MembershipError, roleFromGrant, ROLES } from "@codefox/shared/access";
import type { MemberKind, MemberStatus, MembershipRefusal, PeopleFoldResult, Role } from "@codefox/shared/access";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { firstSignIn, isFirstOwner } from "@codefox/shared/auth/first-owner.ts";
import { insertFirstAdmin } from "@codefox/shared/auth/first-admin.ts";
import { newSessionToken, sessionDigest, sessionExpiry, type SessionPolicy } from "@codefox/shared/auth/db-session.ts";
import { normalizeEmail } from "@codefox/shared/tenancy/domains.ts";
import {
  assertPasswordPolicy,
  hashPassword,
  passwordNeedsRehash,
  verifyUserPassword,
} from "@codefox/shared/auth/password.ts";
import { centralStatusGovernance } from "@/lib/access/feed";
import { AppError } from "@/lib/errors";
import { centralStaffGovernance, seedOwnerEmail } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { inboxes, loginThrottles, staffSessions, users } from "@/lib/db/schema";
import { notFound, requireLiveAdmin } from "@/lib/domain/access";
import { AGENT_SIGN_IN_REFUSAL, AgentCannotSignInError } from "./agents";
import type { StaffUser } from "./types";
import { noPeopleYet, seedAutomaticDefaults } from "@/lib/ai/automatic";

/** A staff session lasts one working day and never rolls forward (the suite's rules, this product's numbers). */
const SESSION_POLICY: SessionPolicy = { ttlMs: 8 * 60 * 60 * 1000, renewBelowMs: 0 };
const THROTTLE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The services are guarded, not the doors, so no door can be written without the guard. */
function centralRoleRefusal(): AppError | null {
  const central = centralStaffGovernance();
  if (!central) return null;
  return new AppError(
    "auth.role_managed_by_admin",
    409,
    `Staff roles are managed in Foxden Admin, at ${central.adminUrl}. Set the role there and it applies at that person's next sign-in. Culpeo still grants inboxes.`,
  );
}

function centralAddRefusal(): AppError | null {
  const central = centralStaffGovernance();
  if (!central) return null;
  return new AppError(
    "auth.people_managed_by_admin",
    409,
    `People are added in Foxden Admin, at ${central.adminUrl}. Give the person access to Culpeo there and their account appears here at their first sign-in.`,
  );
}

function centralStatusRefusal(): AppError | null {
  const central = centralStatusGovernance();
  if (!central) return null;
  return new AppError(
    "auth.people_managed_by_admin",
    409,
    `People are switched off and on in Foxden Admin, at ${central.adminUrl}. Take the person's access to Culpeo away there and their sessions here end within a minute; give it back to let them in again.`,
  );
}

/** The suite's password policy (12..256), refused in this product's error vocabulary. */
async function hashStaffPassword(password: string): Promise<string> {
  try {
    assertPasswordPolicy(password);
  } catch {
    throw new AppError("auth.invalid_password", 400, "Password must be between 12 and 256 characters.");
  }
  return hashPassword(password);
}

function toStaffUser(row: { id: string; email: string; name: string; role: string; status: string }): StaffUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as Role,
    status: row.status as MemberStatus,
  };
}

export async function provisionUser(
  db: Database,
  input: { email: string; name: string; password: string; role: Role },
): Promise<StaffUser> {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  if (!email || !name) throw new AppError("auth.invalid_user", 400, "Email and name are required.");

  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  // An agent's address is never a password account, whatever password is offered.
  if (existing?.kind === "agent") throw new AgentCannotSignInError();
  if (existing) {
    const samePassword = await verifyUserPassword(existing.passwordHash, input.password);
    if (existing.name === name && existing.role === input.role && samePassword) return toStaffUser(existing);
    throw new AppError("auth.user_exists", 409, "A user with this email already exists with different account details.");
  }

  // After the idempotent answer above, so this refuses a creation and never a re-run that changes nothing.
  // While Admin manages the people, a password account made here would be one Admin never granted and no
  // assertion could reach.
  // Except the first administrator, made from the box by `scripts/provision-user.ts`: refusing it would leave an
  // instance nobody can administer. `scripts/evaluate-assistance.ts` relies on the same exemption.
  const refusal = centralAddRefusal();
  if (refusal && (input.role !== "admin" || (await activeAdminCount(db)) > 0)) throw refusal;

  const passwordHash = await hashStaffPassword(input.password);
  try {
    const [created] = await db.insert(users).values({
      id: randomUUID(), email, name, passwordHash, role: input.role, status: "active",
    }).returning();
    if (!created) throw new Error("User insert returned no row");
    await grantOnlyInbox(db, created.id);
    return toStaffUser(created);
  } catch (error) {
    const [raced] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!raced) throw error;
    if (raced.kind === "agent") throw new AgentCannotSignInError();
    const samePassword = await verifyUserPassword(raced.passwordHash, input.password);
    if (raced.name === name && raced.role === input.role && samePassword) return toStaffUser(raced);
    throw new AppError("auth.user_exists", 409, "A user with this email already exists with different account details.");
  }
}

/**
 * The first manager of an install running alone, from /setup. One advisory lock, then an insert only while no person
 * exists, so two first boots at once make one manager. Null once anybody exists.
 */
export async function createFirstManager(
  db: Database,
  input: { email: string; name: string; password: string },
): Promise<StaffUser | null> {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  if (!email || !name) throw new AppError("auth.invalid_user", 400, "Email and name are required.");
  const passwordHash = await hashStaffPassword(input.password);
  const row = await insertFirstAdmin<{ id: string; email: string; name: string; role: string }>(
    db, users, { id: randomUUID(), email, name, passwordHash }, { personsOnly: true },
  );
  return row ? toStaffUser({ ...row, status: "active" }) : null;
}

export type StaffListEntry = StaffUser & { inboxIds: string[] };

/**
 * Who changed a role, for the audit row. A null `actor_user_id` alone cannot tell Admin applying a central decision
 * from somebody with a shell on the box, so a null author names its source.
 */
type RoleAuthor = { userId: string } | { source: "codefox-admin" | "cli" };

/** The Staff settings screen: every account regardless of status, with the inboxes each member is granted. */
export async function listStaff(db: Database, actor: StaffUser): Promise<StaffListEntry[]> {
  await requireLiveAdmin(db, actor);
  const rows = await db.execute(sql`
    select u.id, u.email, u.name, u.role, u.status,
      coalesce((select json_agg(g.inbox_id) from inbox_grants g where g.user_id = u.id), '[]'::json) as inbox_ids
    from users u
    order by u.name, u.id
  `);
  return rows.map((row) => ({
    ...toStaffUser(row as { id: string; email: string; name: string; role: string; status: string }),
    inboxIds: (row.inbox_ids as string[] | null) ?? [],
  }));
}

/**
 * Every administrator row plus the target, locked, as the snapshot the shared membership predicates read.
 * One query for both writes that can leave an instance with no administrator: two locks would let a demotion
 * race a deactivation.
 */
async function lockMembership(tx: Database, targetId: string): Promise<(StaffUser & { kind: MemberKind })[]> {
  const rows = await tx.execute(sql`
    select id, email, name, role, status, kind from users
    where role = 'admin' or id = ${targetId}
    for update
  `);
  return rows.map((row) => ({
    id: String(row.id), email: String(row.email), name: String(row.name),
    role: row.role as Role, status: row.status as MemberStatus,
    // The shared predicates read `kind` to keep an agent out of the administrator count and out of `admin`.
    kind: row.kind === "agent" ? ("agent" as const) : ("person" as const),
  }));
}

/**
 * How many administrators could administer this instance right now. Unlocked on purpose: the one caller asks
 * only whether this install still has a way in. The write that must not race is the demotion, and
 * `lockMembership` holds that one.
 */
/** Whether any active person can sign in with a password here: what the sign-in page's `passwordDoor` reads. */
export async function hasPasswordAccounts(db: Database): Promise<boolean> {
  const rows = await db.execute(sql`select 1 from users where password_hash is not null and status = 'active' and kind = 'person' limit 1`);
  return rows.length > 0;
}

async function activeAdminCount(db: Database): Promise<number> {
  const [row] = await db.execute(sql`select count(*)::int as n from users where role = 'admin' and status = 'active' and kind <> 'agent'`);
  return Number(row?.n ?? 0);
}

/**
 * Disabling takes effect at once: `resolveSession` and `resolveSuiteActor` both require `status = 'active'`. Refuses
 * to disable the last active administrator.
 * Refused in both directions while Admin switches people off and on (`centralStatusRefusal`). Where Admin governs the
 * roles but its switch does not reach (the feed unpaired, or not enforcing), this still works, so a leaver can always
 * be removed from somewhere.
 */
export async function setUserStatus(db: Database, actor: StaffUser, targetId: string, active: boolean): Promise<StaffUser> {
  const live = await requireLiveAdmin(db, actor);
  // After the administrator check, as `setUserRole` does: a member is told they are not an administrator.
  const refusal = centralStatusRefusal();
  if (refusal) throw refusal;
  return db.transaction(async (transaction) => {
    const members = await lockMembership(transaction as unknown as Database, targetId);
    const target = members.find((member) => member.id === targetId);
    if (!target) throw new AppError("resource_not_found", 404, "Resource not found.");
    const verdict = canSetActive(members, targetId, active);
    if (!verdict.allowed) {
      if (verdict.reason === "last-admin") throw new AppError("auth.last_admin", 409, "The last person who can manage Culpeo cannot be switched off.");
      return toStaffUser(target); // no-op: already in the requested state
    }
    const status: MemberStatus = active ? "active" : "deactivated";
    await transaction.execute(sql`update users set status = ${status}, updated_at = now() where id = ${targetId}`);
    await transaction.execute(sql`
      insert into audit_events (id, actor_user_id, action, details)
      values (${randomUUID()}, ${live.id}, ${active ? "staff_enabled" : "staff_disabled"}, ${JSON.stringify({ targetId })}::jsonb)
    `);
    return { ...target, status };
  });
}

/**
 * The last administrator cannot be demoted, by anyone, including themselves: checked on the snapshot `lockMembership`
 * has locked. Self-demotion is otherwise allowed.
 * Inbox grants are left as they are in both directions. A promoted member keeps rows that are inert until a later
 * demotion. An administrator who never held a grant becomes a member who can see nothing, so this answers with
 * `inboxIds`, what the account can now reach.
 * Takes effect on the target's next request, because the role is read from this row, so no session is revoked.
 */
export async function setUserRole(db: Database, actor: StaffUser, targetId: string, role: Role): Promise<StaffListEntry> {
  const live = await requireLiveAdmin(db, actor);
  // After the administrator check, not before: somebody who is not an administrator is told that,
  // rather than being told about Codefox Admin for a control they could not use either way.
  const refusal = centralRoleRefusal();
  if (refusal) throw refusal;
  // The column's CHECK is the backstop; this is what turns a caller's typo into a sentence. Both doors parse the role with the same zod enum, so only a script gets here.
  if (!isRole(role)) throw new AppError("auth.invalid_role", 400, `A role must be one of: ${ROLES.join(", ")}.`);
  const { entry, refused } = await applyRole(db, { userId: live.id }, targetId, role);
  if (refused === "last-admin") {
    throw new AppError("auth.last_admin", 409, "The last person who can manage Culpeo cannot be moved to Can use. Give someone else Can manage first.");
  }
  if (refused === "agent-admin") throw new AppError("auth.agent_admin", 409, "An agent can only use Culpeo: it cannot be given Can manage.");
  return entry; // `no-op` (already in that role) answers with the row, not an error
}

/** Every role path uses this one locked write, so the last-administrator rule holds for all of them. */
async function applyRole(
  db: Database,
  author: RoleAuthor,
  targetId: string,
  role: Role,
): Promise<{ entry: StaffListEntry; refused: MembershipRefusal | null }> {
  const actorId = "userId" in author ? author.userId : null;
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const inboxIdsOf = async () => {
      const grants = await tx.execute(sql`select inbox_id from inbox_grants where user_id = ${targetId}::uuid order by inbox_id`);
      return grants.map((row) => String(row.inbox_id));
    };
    // `lockMembership`'s `for update` is both the lock and the read, so `lock` has nothing left to do: one
    // locking query, as before. The snapshot is kept so a refusal can still answer with the target's row.
    let members: (StaffUser & { kind: MemberKind })[] = [];
    try {
      const outcome = await changeRoleLocked({
        lock: async () => {},
        members: async () => (members = await lockMembership(tx, targetId)),
        write: async (target, next) => {
          await tx.execute(sql`update users set role = ${next}, updated_at = now() where id = ${targetId}`);
          await tx.execute(sql`
            insert into audit_events (id, actor_user_id, action, details)
            values (${randomUUID()}, ${actorId}, 'staff_role_changed',
              ${JSON.stringify({
                targetId, fromRole: target.role, toRole: next,
                ...("source" in author ? { source: author.source } : {}),
              })}::jsonb)
          `);
        },
      }, targetId, role);
      const inboxIds = await inboxIdsOf();
      return outcome.changed
        ? { entry: { ...outcome.before, role, inboxIds }, refused: null }
        : { entry: { ...outcome.target, inboxIds }, refused: "no-op" as const };
    } catch (error) {
      if (!(error instanceof MembershipError)) throw error;
      const target = members.find((member) => member.id === targetId);
      if (error.reason === "not-found" || !target) throw notFound();
      return { entry: { ...target, inboxIds: await inboxIdsOf() }, refused: error.reason };
    }
  });
}

export type InboxAccessAction = "grant" | "revoke";
export type InboxAccessResult = "granted" | "revoked" | "unchanged";

/**
 * The insert re-states the rule instead of trusting the caller's lookup: only an active member and an inbox that
 * exists get a grant, so a member deactivated in between is answered "unchanged". A revoke carries no such predicate
 * on purpose: access should still come away from a disabled account.
 */
async function writeInboxGrant(
  db: Database,
  userId: string,
  inboxId: string,
  action: InboxAccessAction,
  actorUserId: string | null,
  /** What gave it, when it was no person and no script. */
  source?: string,
): Promise<InboxAccessResult> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const result = await applyGrant(tx, userId, inboxId, action);
    // Only a real change is recorded, in the same transaction as the grant, so a rolled-back write leaves no record.
    if (result !== "unchanged") {
      await tx.execute(sql`
        insert into audit_events (id, inbox_id, actor_user_id, action, details)
        values (${randomUUID()}, ${inboxId}::uuid, ${actorUserId}::uuid,
          ${result === "granted" ? "inbox_access_granted" : "inbox_access_revoked"},
          ${JSON.stringify({ targetId: userId, ...(source ? { source } : {}) })}::jsonb)
      `);
    }
    return result;
  });
}

/**
 * A new person who can use Culpeo gets its inbox while there is only one, so nobody arrives at an empty queue waiting
 * for a tick nobody was told about (product owner). With two or more inboxes, who reads which is a
 * choice, and a manager makes it. Called once, when the account is made: never for somebody already here, whose
 * inbox may have been taken away on purpose, and never for an agent. `applyGrant` refuses a manager, who sees all.
 */
async function grantOnlyInbox(db: Database, userId: string): Promise<void> {
  const open = await db.select({ id: inboxes.id }).from(inboxes).where(isNull(inboxes.retiredAt)).limit(2);
  if (open.length === 1) await writeInboxGrant(db, userId, open[0]!.id, "grant", null, "only-inbox");
}

async function applyGrant(
  tx: Database,
  userId: string,
  inboxId: string,
  action: InboxAccessAction,
): Promise<InboxAccessResult> {
  if (action === "revoke") {
    const revoked = await tx.execute(sql`
      delete from inbox_grants
      where inbox_id = ${inboxId}::uuid and user_id = ${userId}::uuid
      returning inbox_id
    `);
    // The bell's notices name this inbox's conversations (their subject is in the words), so they leave with the grant.
    if (revoked.length > 0) {
      await tx.execute(sql`
        delete from inbox_notices
        where user_id = ${userId} and href like '/inbox?conversation=%'
          and substring(href from 21) in (select id::text from conversations where inbox_id = ${inboxId}::uuid)
      `);
    }
    return revoked.length > 0 ? "revoked" : "unchanged";
  }
  const granted = await tx.execute(sql`
    insert into inbox_grants (inbox_id, user_id)
    select i.id, u.id from users u, inboxes i
    where u.id = ${userId}::uuid and u.role = 'member' and u.status = 'active' and i.id = ${inboxId}::uuid
    on conflict do nothing
    returning inbox_id
  `);
  return granted.length > 0 ? "granted" : "unchanged";
}

/**
 * Grant or revoke one member's access to one inbox. The administrator check lives here rather than in the route or
 * the tool, so the doors cannot drift.
 */
export async function setInboxAccess(
  db: Database,
  actor: StaffUser,
  input: { userId: string; inboxId: string; action: InboxAccessAction },
): Promise<InboxAccessResult> {
  const live = await requireLiveAdmin(db, actor);
  const [member] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.id, input.userId), eq(users.role, "member"), eq(users.status, "active"))).limit(1);
  const [inbox] = await db.select({ id: inboxes.id }).from(inboxes).where(eq(inboxes.id, input.inboxId)).limit(1);
  // One refusal for no such account, not an active member, and no such inbox. An administrator target is refused too:
  // they already read every inbox, so a grant would mean nothing and a revoke could not be kept.
  if (!member || !inbox) throw notFound();
  // `live.id`, not `actor.id`: the audit row names the account proved live and administrator at write time.
  return writeInboxGrant(db, input.userId, input.inboxId, input.action, live.id);
}

/**
 * There is no `requireLiveAdmin`, because a shell on the box is the authority. It goes through `applyRole`, so the
 * last-administrator invariant and the audit row hold, and it refuses while Admin governs roles.
 */
export async function setUserRoleByEmail(db: Database, input: { email: string; role: string }): Promise<StaffListEntry> {
  const refusal = centralRoleRefusal();
  if (refusal) throw refusal;
  if (!isRole(input.role)) throw new Error(`A role must be one of: ${ROLES.join(", ")}.`);
  const email = normalizeEmail(input.email);
  if (!email) throw new Error("A staff email and a role are required.");
  const [account] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (!account) throw new Error(`No staff account exists for email ${email}.`);
  const { entry, refused } = await applyRole(db, { source: "cli" }, account.id, input.role);
  if (refused === "last-admin") {
    throw new Error("The last person who can manage Culpeo cannot be moved to Can use. Give someone else Can manage first.");
  }
  if (refused === "agent-admin") throw new Error("An agent can only use Culpeo: it cannot be given Can manage.");
  return entry;
}

export async function setInboxAccessByEmail(
  db: Database,
  input: { action: string; email: string; inboxSlug: string },
): Promise<InboxAccessResult> {
  if (input.action !== "grant" && input.action !== "revoke") throw new Error("Action must be grant or revoke.");
  const email = normalizeEmail(input.email);
  const inboxSlug = input.inboxSlug.trim();
  if (!email || !inboxSlug) throw new Error("Member email and inbox slug are required.");
  const [member] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.email, email), eq(users.role, "member"), eq(users.status, "active"))).limit(1);
  if (!member) throw new Error(`No active member exists for email ${email}.`);
  const [inbox] = await db.select({ id: inboxes.id }).from(inboxes).where(eq(inboxes.slug, inboxSlug)).limit(1);
  if (!inbox) throw new Error(`No inbox exists for inbox slug ${inboxSlug}.`);
  return writeInboxGrant(db, member.id, inbox.id, input.action, null);
}

type LoginOutcome =
  | { kind: "ok"; user: StaffUser; token: string; expiresAt: Date; staleHash: string | null }
  | { kind: "invalid" }
  | { kind: "agent" }
  | { kind: "throttled" };

export async function login(
  db: Database,
  input: { email: string; password: string },
): Promise<{ token: string; user: StaffUser; expiresAt: Date }> {
  const email = normalizeEmail(input.email);
  const outcome = await db.transaction<LoginOutcome>(async (transaction) => {
    await transaction.execute(sql`
      insert into login_throttles (normalized_email, failed_attempts, window_started_at)
      values (${email}, 0, now())
      on conflict (normalized_email) do nothing
    `);
    const throttleRows = await transaction.execute(sql`
      select failed_attempts, window_started_at
      from login_throttles where normalized_email = ${email} for update
    `);
    const throttle = throttleRows[0] as { failed_attempts: number; window_started_at: Date };
    const now = new Date();
    let failures = throttle.failed_attempts;
    if (now.getTime() - new Date(throttle.window_started_at).getTime() >= THROTTLE_WINDOW_MS) {
      failures = 0;
      await transaction.update(loginThrottles).set({ failedAttempts: 0, windowStartedAt: now })
        .where(eq(loginThrottles.normalizedEmail, email));
    }
    if (failures >= MAX_FAILED_ATTEMPTS) return { kind: "throttled" };

    const [account] = await transaction.select().from(users).where(eq(users.email, email)).limit(1);
    // An unknown email and an SSO-only account (no password) both burn a hash, so neither is told apart by timing.
    const passwordMatches = await verifyUserPassword(account?.passwordHash ?? null, input.password);
    // An agent never signs in, with any password (it has none, and one planted by hand still does not count).
    if (account?.kind === "agent") return { kind: "agent" };
    if (!account || !passwordMatches || account.status !== "active") {
      await transaction.update(loginThrottles).set({ failedAttempts: failures + 1 })
        .where(eq(loginThrottles.normalizedEmail, email));
      return { kind: "invalid" };
    }

    await transaction.update(loginThrottles).set({ failedAttempts: 0, windowStartedAt: now })
      .where(eq(loginThrottles.normalizedEmail, email));
    const { token, expiresAt } = await createSession(transaction, account.id, now);
    const staleHash = account.passwordHash && passwordNeedsRehash(account.passwordHash) ? account.passwordHash : null;
    return { kind: "ok", user: toStaffUser(account), token, expiresAt, staleHash };
  });

  if (outcome.kind === "throttled") {
    throw new AppError("auth.too_many_attempts", 429, "Too many sign-in attempts. Try again later.");
  }
  if (outcome.kind === "agent") throw new AgentCannotSignInError();
  if (outcome.kind === "invalid") {
    throw new AppError("auth.invalid_credentials", 401, "Email or password is incorrect.");
  }
  if (outcome.staleHash) await upgradePasswordHash(db, outcome.user.id, outcome.staleHash, input.password);
  return { token: outcome.token, user: outcome.user, expiresAt: outcome.expiresAt };
}

/**
 * Best-effort: the sign-in already succeeded. The `where` on the old hash stops it overwriting a password
 * changed in between.
 */
async function upgradePasswordHash(db: Database, userId: string, staleHash: string, password: string): Promise<void> {
  try {
    const passwordHash = await hashPassword(password);
    await db.update(users).set({ passwordHash, updatedAt: new Date() })
      .where(and(eq(users.id, userId), eq(users.passwordHash, staleHash)));
  } catch (error) {
    console.warn("[auth] password rehash failed:", error instanceof Error ? error.message : String(error));
  }
}

/**
 * The Codefox callback passes the assertion's `sid`, so Admin's back-channel sign-out can end the
 * session (`revokeSessionsBySid`).
 */
export async function createSession(
  executor: Pick<Database, "insert">,
  userId: string,
  now: Date = new Date(),
  codefoxSid: string | null = null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const expiresAt = sessionExpiry(now, SESSION_POLICY);
  await executor.insert(staffSessions).values({ id: randomUUID(), userId, tokenDigest: sessionDigest(token), expiresAt, codefoxSid });
  return { token, expiresAt };
}

/**
 * Bring one account to the role Admin's assertion names, through the same locked write as the local control.
 * A refusal is kept and logged, never raised. Demoting the only active administrator would leave an instance nobody
 * can put right; Admin can promote somebody else first, or revoke the grant to take access away. And sign-in must not
 * depend on the fold: a role sync that threw would lock the front door for everybody.
 */
async function foldCentralRole(db: Database, account: StaffUser, role: Role): Promise<Role> {
  try {
    if (await foldSignInRole(adminRoleFold(db), account.id, role)) return role;
  } catch (error) {
    console.warn(`[auth] role fold failed for ${account.id}:`, error instanceof Error ? error.message : String(error));
  }
  return account.role;
}

/** A refusal `applyRole` returned, thrown so the suite's fold (`@codefox/shared/access`) logs it and keeps the row. */
class RoleFoldRefusal extends Error {}

/** `no-op` is not a refusal: a concurrent write already said what Admin says. */
function adminRoleFold(db: Database) {
  return {
    mapGrant: roleFromGrant,
    isRefusal: (error: unknown) => error instanceof RoleFoldRefusal,
    async applyRole(userId: string, to: { role: Role }): Promise<void> {
      const { refused } = await applyRole(db, { source: "codefox-admin" }, userId, to.role);
      if (refused && refused !== "no-op") throw new RoleFoldRefusal(refused);
    },
  };
}

/**
 * The worker's periodic fold while Admin governs roles: every active account's role brought to the word Admin's live
 * grant names, so a change reaches a person who never signs in again with Codefox. Nothing for a person with no live
 * grant: an empty or stale fold must not demote a team.
 * Reactivation only where Admin is also the switch (`centralStatusGovernance`). Otherwise switched-off accounts are
 * not handed over at all. Where it is, an account is switched off when Admin suspends the person or takes Culpeo from
 * them, and back on only by a grant Admin gave after that. "When" is the row's `updated_at`, which nothing moves
 * backwards, so a later write can only make an account harder to switch back on.
 */
export async function syncStaffRolesFromAdmin(
  db: Database,
  liveGrants: () => Promise<ReadonlyMap<string, { role: string; grantedAt: string }>>,
  removals?: () => Promise<ReadonlyMap<string, unknown> | null>,
): Promise<PeopleFoldResult> {
  if (!centralStaffGovernance()) return { changed: 0, refused: 0, reactivated: 0 };
  const statusInAdmin = centralStatusGovernance() !== null;
  return foldPeopleFromAdmin({
    ...adminRoleFold(db),
    listMembers: async () => {
      const rows = await db.select({ id: users.id, role: users.role, kind: users.kind, status: users.status, updatedAt: users.updatedAt })
        .from(users).where(statusInAdmin ? inArray(users.status, ["active", "deactivated"]) : eq(users.status, "active"));
      return rows.map(({ status, updatedAt, ...member }) => ({ ...member, disabledAt: status === "deactivated" ? updatedAt : null }));
    },
    liveGrants,
    // Admin's own change, with no person in this instance behind it: the audit row says so, as a folded role does.
    reactivate: async (userId) => {
      await db.transaction(async (transaction) => {
        const enabled = await transaction.execute(sql`
          update users set status = 'active', updated_at = now() where id = ${userId} and status = 'deactivated' returning id
        `);
        if (enabled.length === 0) return;
        await transaction.execute(sql`
          insert into audit_events (id, actor_user_id, action, details)
          values (${randomUUID()}, null, 'staff_enabled', ${JSON.stringify({ targetId: userId, source: "codefox-admin" })}::jsonb)
        `);
      });
    },
    // Only where Admin is the switch, as reactivation: a person it suspended or took Culpeo from is switched off
    // under `setUserStatus`'s lock and last-administrator rule, so no conversation is offered to them and no notice sent.
    ...(statusInAdmin && removals
      ? {
          removals,
          deactivate: async (userId: string) => {
            await db.transaction(async (transaction) => {
              const members = await lockMembership(transaction as unknown as Database, userId);
              const verdict = canSetActive(members, userId, false);
              if (!verdict.allowed) {
                if (verdict.reason === "last-admin") throw new RoleFoldRefusal("the last person who can manage Culpeo");
                return;
              }
              await transaction.execute(sql`update users set status = 'deactivated', updated_at = now() where id = ${userId} and status = 'active'`);
              await transaction.execute(sql`
                insert into audit_events (id, actor_user_id, action, details)
                values (${randomUUID()}, null, 'staff_disabled', ${JSON.stringify({ targetId: userId, source: "codefox-admin" })}::jsonb)
              `);
            });
          },
        }
      : {}),
  });
}

/**
 * Returns null for an account that is switched off: SSO is never a way around the switch.
 * A role word this product does not know changes nobody: a new account lands as a member, an existing
 * one keeps its role.
 */
export async function provisionCodefoxUser(
  db: Database,
  claims: AssertionClaims,
): Promise<StaffUser | null | typeof AGENT_SIGN_IN_REFUSAL> {
  const granted = centralStaffGovernance() ? roleFromGrant(claims.app_role)?.role ?? null : null;
  const email = normalizeEmail(claims.email);
  const linked = claims.app_user_id && UUID.test(claims.app_user_id)
    ? (await db.select().from(users).where(eq(users.id, claims.app_user_id)).limit(1))[0]
    : undefined;
  const byEmail = async () => (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
  let account = linked ?? await byEmail();
  let isNew = false;
  if (!account) {
    if (!email) throw new AppError("auth.invalid_user", 400, "The assertion carried no email.");
    const name = claims.name?.trim() || email;
    // The first person of a new installation: its inboxes start in drafts where Admin is connected (lib/ai/automatic.ts).
    const firstSetup = await noPeopleYet(db);
    try {
      [account] = await db.insert(users).values({
        id: randomUUID(), email, name, passwordHash: null, role: granted ?? "member", status: "active",
      }).returning();
      isNew = true;
    } catch (error) {
      account = await byEmail(); // a concurrent first sign-in won the unique email
      if (!account) throw error;
    }
    if (!account) throw new Error("User insert returned no row");
    if (firstSetup) await seedAutomaticDefaults(db);
  }
  // An agent never signs in: not by id, not by its address (its row exists, so it is never "a new member").
  if (account.kind === "agent") return AGENT_SIGN_IN_REFUSAL;
  if (account.status !== "active") return null;
  const user = toStaffUser(account);
  // The suite's first-owner rule: `SEED_OWNER_EMAIL` signing in while no active manager exists becomes one, under the
  // rule's lock. Without it an install reached only through Admin would have no manager.
  const owner = seedOwnerEmail();
  if (!centralStaffGovernance() && user.role !== "admin" && isFirstOwner(email, owner)) {
    const first = await firstSignIn<StaffUser>(db, {
      email,
      ownerEmail: owner,
      isSetUp: async (q) => (await activeAdminCount(q as Database)) > 0,
      claim: (tx) => promoteFirstOwner(tx as Database, user),
    });
    if (first.kind === "first_admin") return first.user;
  }
  // After the first owner, who has just become a manager and needs no grant.
  if (isNew) await grantOnlyInbox(db, user.id);
  // Only for an account that already existed: a new one was inserted at the granted role above, and an
  // account that is switched off has already been refused — folding a role onto it would write an audit
  // row for a sign-in that is not happening.
  if (!granted || granted === user.role) return user;
  return { ...user, role: await foldCentralRole(db, user, granted) };
}

/** The first owner made a manager, with the audit row a role change writes, its source named. */
async function promoteFirstOwner(tx: Database, user: StaffUser): Promise<StaffUser> {
  await tx.execute(sql`update users set role = 'admin', updated_at = now() where id = ${user.id}`);
  await tx.execute(sql`
    insert into audit_events (id, actor_user_id, action, details)
    values (${randomUUID()}, null, 'staff_role_changed',
      ${JSON.stringify({ targetId: user.id, fromRole: user.role, toRole: "admin", source: "first-owner" })}::jsonb)
  `);
  return { ...user, role: "admin" };
}

export async function resolveSession(db: Database, token: string): Promise<StaffUser | null> {
  const [row] = await db.select({
    id: users.id, email: users.email, name: users.name, role: users.role, status: users.status,
  }).from(staffSessions).innerJoin(users, eq(staffSessions.userId, users.id)).where(and(
    eq(staffSessions.tokenDigest, sessionDigest(token)),
    isNull(staffSessions.revokedAt),
    gt(staffSessions.expiresAt, new Date()),
    eq(users.status, "active"),
    // A session is only ever minted for a person; this keeps one from outliving a row that became an agent.
    eq(users.kind, "person"),
  )).limit(1);
  return row ? toStaffUser(row) : null;
}

export async function revokeSession(db: Database, token: string): Promise<string | null> {
  const [row] = await db.update(staffSessions).set({ revokedAt: new Date() })
    .where(and(eq(staffSessions.tokenDigest, sessionDigest(token)), isNull(staffSessions.revokedAt)))
    .returning({ sid: staffSessions.codefoxSid });
  return row?.sid ?? null;
}

/** Admin's back-channel sign-out: revokes every live session that browser's suite session minted here. */
export async function revokeSessionsBySid(db: Database, sid: string): Promise<number> {
  if (!sid) return 0;
  const rows = await db.update(staffSessions).set({ revokedAt: new Date() })
    .where(and(eq(staffSessions.codefoxSid, sid), isNull(staffSessions.revokedAt)))
    .returning({ id: staffSessions.id });
  return rows.length;
}

