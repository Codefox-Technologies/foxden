import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { and, asc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { canSetActive, changeRoleLocked, isRole, MEMBERSHIP_COPY, MembershipError, type Member, type MemberStatus, type Role } from "@codefox/shared/access";
import { assertPasswordPolicy, hashPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { issueLinkToken, LINK_TTL_MS, linkTokenDigest } from "@codefox/shared/auth/link-token.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { destroyUserSessions, type User } from "@/lib/auth/session";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { audit, organisations, passwordLinks, sessions, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { settleAccounts } from "@/lib/integrations/fennec/accounts";
import type { Viewer } from "@/lib/spaces/access";

/**
 * The organisation's people, standalone (§8.5): who can sign in and with which role, under the suite's
 * last-admin rule (`canChangeRole`, `canSetActive`), re-read under the organisation's row lock. Paired
 * with Foxden Admin, people are added on Admin's People page; roles and switching off stay here, unless
 * Admin manages people (`PEOPLE_MANAGED_BY=admin`, ./from-admin.ts), when Admin is their only author.
 */

/** A change the last-admin rule (or an unknown person) refuses: the product's refusal, not a fault. */
export class MembershipRefusal extends Error {}

export interface Person extends Member {
  name: string;
  agent: boolean;
  hasPassword: boolean;
  joined: Date;
}

/**
 * A person's standing for the last-manager rule and the People list: switched off;
 * else invited while they have never set a password, are signed in nowhere, and this instance draws no other door
 * they could sign in by (a link made for them and not used yet); else active. An invited manager does not count as
 * one, or the only manager who can sign in could step down on the strength of a link nobody has opened. An agent never
 * signs in, so it is never invited.
 */
export function personStatus(row: { kind: "person" | "agent"; deactivatedAt: Date | null; passwordHash: string | null; signedIn: boolean }, otherDoors: boolean): MemberStatus {
  if (row.deactivatedAt) return "deactivated";
  return row.kind === "person" && row.passwordHash === null && !row.signedIn && !otherDoors ? "invited" : "active";
}

/** Everyone in the viewer's organisation, people and agents. */
export async function listPeople(db: DbOrTx, viewer: Pick<Viewer, "organisationId">): Promise<Person[]> {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      kind: users.kind,
      deactivatedAt: users.deactivatedAt,
      passwordHash: users.passwordHash,
      joined: users.createdAt,
      // Signed in somewhere now: a way in, whatever else they have.
      // Each column named with its table: drizzle prints a bare column here, and a bare "id" inside the subquery is the
      // session's own, so the test was never true.
      signedIn: sql<boolean>`exists (select 1 from ${sessions} where ${sessions}.user_id = ${users}.id and ${sessions}.expires_at > now())`,
    })
    .from(users)
    .where(eq(users.organisationId, viewer.organisationId))
    .orderBy(asc(users.name));
  const doors = signInDoors();
  const otherDoors = doors.codefox || doors.google || doors.entra || doors.otherDirect;
  return rows.map(({ kind, deactivatedAt, passwordHash, signedIn, ...p }) => ({ ...p, status: personStatus({ kind, deactivatedAt, passwordHash, signedIn: Boolean(signedIn) }, otherDoors), agent: kind === "agent", hasPassword: passwordHash !== null }));
}

function requireAdmin(viewer: Viewer): void {
  if (viewer.role !== "admin") throw new Error("Only a manager can change who is in the organisation.");
}

/** The organisation's row lock: membership writes in one organisation take turns until the transaction ends. */
async function lockOrganisation(tx: Tx, organisationId: string): Promise<void> {
  await tx.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, organisationId)).for("no key update");
}

/**
 * The people the last-manager rule reads, with their kind, so an agent is switched off like anyone (which stops its
 * key) and never stands in for the last manager. The person being changed counts as they stand, never as invited, so
 * the rule keeps one manager even where nobody has signed in yet: "invited" only stops a manager who has never signed in
 * from counting as someone else who could take over. A change from Foxden Admin reads
 * nobody as invited, since Admin signs in everyone it manages.
 */
function guardMembers(people: Person[], by: Author, targetId: string): Member[] {
  return people.map((p) => ({
    ...p,
    kind: p.agent ? ("agent" as const) : ("person" as const),
    status: p.status === "invited" && (p.id === targetId || by.actorId === null) ? ("active" as const) : p.status,
  }));
}

/** The organisation's row lock, then its people as the shared predicates read them. */
async function lockedMembers(tx: Tx, by: Author, targetId: string): Promise<Member[]> {
  await lockOrganisation(tx, by.organisationId);
  return guardMembers(await listPeople(tx, by), by, targetId);
}

const refusal = (reason: string | undefined) =>
  reason === "last-admin"
    ? MEMBERSHIP_COPY.lastAdmin
    : reason === "agent-admin"
      ? "An agent is always a member: it cannot be made a manager."
      : "Nobody in your organisation matches that.";

/** Who made a change: a Library admin, or Foxden Admin (no Library actor) while it manages people. */
interface Author {
  organisationId: string;
  actorId: string | null;
  detail?: Record<string, unknown>;
}

async function record(tx: Tx, by: Author, action: string, userId: string, detail: Record<string, unknown>): Promise<void> {
  await tx.insert(audit).values({ id: newId("aud"), organisationId: by.organisationId, actorId: by.actorId, action, subjectKind: "user", subjectId: userId, detail: { ...detail, ...by.detail } });
}

const byViewer = (viewer: Viewer): Author => ({ organisationId: viewer.organisationId, actorId: viewer.id });

async function changeRole(db: DbOrTx, by: Author, userId: string, role: Role): Promise<void> {
  await db.transaction(async (tx) => {
    try {
      await changeRoleLocked(
        {
          lock: () => lockOrganisation(tx, by.organisationId),
          // Agents come with their kind, so promoting one is the shared `agent-admin` refusal (and none counts as an admin).
          members: async () => guardMembers(await listPeople(tx, by), by, userId),
          write: async (_target, next) => {
            await tx.update(users).set({ role: next }).where(and(eq(users.id, userId), eq(users.organisationId, by.organisationId)));
            await record(tx, by, "user.role", userId, { to: next });
          },
        },
        userId,
        role,
      );
    } catch (e) {
      if (e instanceof MembershipError) throw new MembershipRefusal(refusal(e.reason));
      throw e;
    }
  });
}

async function changeActive(db: DbOrTx, by: Author, userId: string, active: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const verdict = canSetActive(await lockedMembers(tx, by, userId), userId, active);
    if (verdict.reason === "no-op") return;
    if (!verdict.allowed) throw new MembershipRefusal(refusal(verdict.reason));
    await tx.update(users).set({ deactivatedAt: active ? null : new Date() }).where(and(eq(users.id, userId), eq(users.organisationId, by.organisationId)));
    if (!active) await destroyUserSessions(tx, userId);
    // What they edit as the owner of a client in Fennec goes with them, and comes back with them.
    await settleAccounts(tx, by.organisationId, { userId });
    await record(tx, by, active ? "user.reactivated" : "user.deactivated", userId, {});
  });
}

export async function setRole(db: DbOrTx, viewer: Viewer, userId: string, role: string): Promise<void> {
  requireAdmin(viewer);
  if (!isRole(role)) throw new Error("Choose a level.");
  await changeRole(db, byViewer(viewer), userId, role);
}

/** Switches a person off (signed out everywhere, nothing deleted) or back on. */
export async function setActive(db: DbOrTx, viewer: Viewer, userId: string, active: boolean): Promise<void> {
  requireAdmin(viewer);
  await changeActive(db, byViewer(viewer), userId, active);
}

/** Foxden Admin as the author (`PEOPLE_MANAGED_BY=admin`): the person's organisation, no Library actor. */
async function fromAdmin(db: DbOrTx, userId: string): Promise<Author> {
  const [row] = await db.select({ organisationId: users.organisationId }).from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw new MembershipRefusal("Nobody in Vulpes matches that.");
  return { organisationId: row.organisationId, actorId: null, detail: { via: "codefox-admin" } };
}

/** The role Foxden Admin granted, under the same last-admin rule and audit as an admin's change. */
export async function setRoleFromAdmin(db: DbOrTx, userId: string, role: Role): Promise<void> {
  await changeRole(db, await fromAdmin(db, userId), userId, role);
}

/** A person Foxden Admin granted access to again after they were switched off here. */
export async function reactivateFromAdmin(db: DbOrTx, userId: string): Promise<void> {
  await changeActive(db, await fromAdmin(db, userId), userId, true);
}

/** A person Foxden Admin suspended or took Library from: signed out everywhere, under the same last-admin rule. */
export async function deactivateFromAdmin(db: DbOrTx, userId: string): Promise<void> {
  await changeActive(db, await fromAdmin(db, userId), userId, false);
}

/** A one-time link for a person to set their password; their older links stop working. Returns the raw token. */
export async function createPasswordLink(db: DbOrTx, viewer: Viewer, userId: string): Promise<string> {
  requireAdmin(viewer);
  const { token, digest, expiresAt } = issueLinkToken(LINK_TTL_MS.libraryPasswordLink);
  await db.transaction(async (tx) => {
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
    if (!person) throw new Error("Nobody active in your organisation matches that.");
    await tx.update(passwordLinks).set({ usedAt: new Date() }).where(and(eq(passwordLinks.userId, userId), isNull(passwordLinks.usedAt)));
    await tx.insert(passwordLinks).values({
      id: digest,
      organisationId: viewer.organisationId,
      userId,
      createdBy: viewer.id,
      expiresAt,
    });
  });
  return token;
}

/** Adds a person to the viewer's organisation and makes their first set-your-password link. */
export async function addPerson(db: DbOrTx, viewer: Viewer, input: { email: string; name: string; role: string }): Promise<{ userId: string; token: string }> {
  requireAdmin(viewer);
  const email = input.email.trim().toLowerCase();
  if (!isEmailAddress(email)) throw new Error("Enter an email address.");
  if (!isRole(input.role)) throw new Error("Choose a level.");
  const name = input.name.trim() || email.split("@")[0]!;
  const userId = newId("usr");
  const [made] = await db
    .insert(users)
    .values({ id: userId, organisationId: viewer.organisationId, email, name, role: input.role as Role })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (!made) throw new Error("Someone already signs in with that address.");
  await db.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "user.added", subjectKind: "user", subjectId: userId, detail: { role: input.role } });
  return { userId, token: await createPasswordLink(db, viewer, userId) };
}

/** The person a live link is for, without spending it; null for a used, expired or unknown link. */
export async function passwordLinkPerson(db: DbOrTx, token: string): Promise<Pick<User, "id" | "email" | "name"> | null> {
  const [row] = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(passwordLinks)
    .innerJoin(users, eq(passwordLinks.userId, users.id))
    .where(and(eq(passwordLinks.id, linkTokenDigest(token)), isNull(passwordLinks.usedAt), gt(passwordLinks.expiresAt, sql`now()`), isNull(users.deactivatedAt)));
  return row ?? null;
}

/**
 * Spends a link: sets the password and signs the person out of every other session. A link that is
 * not live costs one lookup, never argon2's hash (which costs memory and CPU on purpose); the spend
 * below re-checks it, so a link used meanwhile is still refused.
 */
export async function usePasswordLink(db: DbOrTx, token: string, password: string): Promise<User | null> {
  assertPasswordPolicy(password);
  if (!(await passwordLinkPerson(db, token))) return null;
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const [link] = await tx
      .update(passwordLinks)
      .set({ usedAt: new Date() })
      .where(and(eq(passwordLinks.id, linkTokenDigest(token)), isNull(passwordLinks.usedAt), gt(passwordLinks.expiresAt, sql`now()`)))
      .returning({ userId: passwordLinks.userId });
    if (!link) return null;
    const [user] = await tx.update(users).set({ passwordHash }).where(and(eq(users.id, link.userId), isNull(users.deactivatedAt))).returning();
    if (!user) return null;
    await destroyUserSessions(tx, user.id);
    return user;
  });
}

/** Your own name. */
export async function renameSelf(db: DbOrTx, user: User, rawName: string): Promise<void> {
  const name = rawName.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new Error("Enter your name.");
  await db.update(users).set({ name }).where(eq(users.id, user.id));
}

/**
 * Your own password: the current one first, if you have one. Every other browser signed in as you is signed out, as a
 * password set through a link and a switched-off account are: a password changed because it got out ends what it
 * opened. `keepToken` is this browser's session, which stays.
 */
export async function changeOwnPassword(db: DbOrTx, user: User, current: string, next: string, keepToken?: string): Promise<void> {
  if (user.passwordHash && !(await verifyUserPassword(user.passwordHash, current))) throw new Error("Your current password is not right.");
  assertPasswordPolicy(next);
  const passwordHash = await hashPassword(next);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    await tx.delete(sessions).where(and(eq(sessions.userId, user.id), keepToken ? ne(sessions.id, sessionDigest(keepToken)) : undefined));
  });
}

