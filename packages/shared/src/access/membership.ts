/** Pure predicates over a member snapshot. Products must re-check them under their own write lock. */

import type { OrgRole } from "../tenancy/domains.ts";

export type Role = OrgRole;

export const ROLES: readonly Role[] = ["admin", "member"];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export type MemberStatus = "active" | "invited" | "deactivated";

export const MEMBER_STATUSES: readonly MemberStatus[] = ["active", "invited", "deactivated"];

/** A person, or a non-human principal (`identities.kind = 'agent'`). */
export type MemberKind = "person" | "agent";

export interface Member {
  id: string;
  email: string;
  name?: string | null;
  role: Role;
  status: MemberStatus;
  /**
   * Absent reads as `person`. A product that has agents MUST pass it: `canChangeRole` reads it to refuse making an
   * agent an admin.
   */
  kind?: MemberKind;
}

export function isAgentMember(member: Pick<Member, "kind">): boolean {
  return member.kind === "agent";
}

/** Deactivation beats invitation. */
export function memberStatus(row: {
  deactivatedAt?: Date | string | null;
  disabledAt?: Date | string | null;
  invitePendingAt?: Date | string | null;
}): MemberStatus {
  if (row.deactivatedAt || row.disabledAt) return "deactivated";
  if (row.invitePendingAt) return "invited";
  return "active";
}

/**
 * Deactivated and invited admins don't count, or an org could demote its only working admin. Nor does an agent: it
 * never signs in to administer anything.
 */
export function activeAdmins(members: readonly Member[]): Member[] {
  return members.filter((m) => m.role === "admin" && m.status === "active" && !isAgentMember(m));
}

export function isLastActiveAdmin(members: readonly Member[], userId: string): boolean {
  const admins = activeAdmins(members);
  return admins.length === 1 && admins[0]!.id === userId;
}

/**
 * `agent-admin`: the change would make an agent an admin, which no product allows.
 */
export type MembershipRefusal = "last-admin" | "not-found" | "no-op" | "agent-admin";

export interface MembershipVerdict {
  allowed: boolean;
  /** Set exactly when `allowed` is false. */
  reason?: MembershipRefusal;
}

const OK: MembershipVerdict = { allowed: true };

/**
 * Demotion is refused only for the last active admin; self-demotion is allowed. An agent is never promoted,
 * whoever asks: it would reach every admin-only tool while reading untrusted text. Demoting one is allowed.
 */
export function canChangeRole(
  members: readonly Member[],
  userId: string,
  next: Role,
): MembershipVerdict {
  const target = members.find((m) => m.id === userId);
  if (!target) return { allowed: false, reason: "not-found" };
  if (target.role === next) return { allowed: false, reason: "no-op" };
  if (next === "admin" && isAgentMember(target)) return { allowed: false, reason: "agent-admin" };
  if (target.role === "admin" && isLastActiveAdmin(members, userId)) {
    return { allowed: false, reason: "last-admin" };
  }
  return OK;
}

/** Refused for the last active admin. */
export function canSetActive(
  members: readonly Member[],
  userId: string,
  active: boolean,
): MembershipVerdict {
  const target = members.find((m) => m.id === userId);
  if (!target) return { allowed: false, reason: "not-found" };
  const currentlyActive = target.status !== "deactivated";
  if (currentlyActive === active) return { allowed: false, reason: "no-op" };
  if (!active && isLastActiveAdmin(members, userId)) {
    return { allowed: false, reason: "last-admin" };
  }
  return OK;
}

/** The row shows the last-admin reason once; per-control guards remain as a backstop. */
export function isRowLocked(members: readonly Member[], userId: string): boolean {
  return isLastActiveAdmin(members, userId);
}

/** A refusal from a membership write, with the predicate's reason. Products catch this one family. */
export class MembershipError extends Error {
  readonly reason: Exclude<MembershipRefusal, "no-op">;
  constructor(reason: Exclude<MembershipRefusal, "no-op">, message?: string) {
    super(message ?? MEMBERSHIP_ERROR_WORDS[reason]);
    this.name = "MembershipError";
    this.reason = reason;
  }
}

/** The change would leave nobody able to administer the organisation. */
export class LastAdminError extends MembershipError {
  constructor(message?: string) {
    super("last-admin", message);
    this.name = "LastAdminError";
  }
}

/** The change would make an agent an admin. */
export class AgentAdminError extends MembershipError {
  constructor(message?: string) {
    super("agent-admin", message);
    this.name = "AgentAdminError";
  }
}

const MEMBERSHIP_ERROR_WORDS: Record<Exclude<MembershipRefusal, "no-op">, string> = {
  "last-admin": "This is the only person who can manage it. Let someone else manage it first.",
  "not-found": "Nobody matches that.",
  "agent-admin": "An agent can only use it: it cannot be given the right to manage it.",
};

export function membershipErrorFor(reason: Exclude<MembershipRefusal, "no-op">): MembershipError {
  if (reason === "last-admin") return new LastAdminError();
  if (reason === "agent-admin") return new AgentAdminError();
  return new MembershipError(reason);
}

/** What `changeRoleLocked` needs from a product, bound to ONE open transaction. */
export interface RoleChangePort<M extends Member = Member> {
  /** Serialize membership writes until the transaction ends (an advisory lock, or the org row's lock). */
  lock(): Promise<void>;
  /** Every member the last-admin rule counts, read AFTER `lock`, with `kind` where the product has agents. */
  members(): Promise<readonly M[]>;
  /** The update and its audit row, in the same transaction. Called only for a real change. */
  write(target: M, next: Role): Promise<void>;
}

export type RoleChangeOutcome<M extends Member = Member> =
  | { changed: true; before: M }
  | { changed: false; target: M };

/**
 * The one role write. The lock is taken BEFORE the read, or the last-admin question is answered from rows another
 * transaction is about to change. An advisory lock, not row locks: two admins demoting each other would deadlock.
 * Unchanged answers `{ changed: false }` with no write and no audit. Every refusal throws a `MembershipError`.
 */
export async function changeRoleLocked<M extends Member>(
  port: RoleChangePort<M>,
  userId: string,
  next: Role,
): Promise<RoleChangeOutcome<M>> {
  await port.lock();
  const members = await port.members();
  const verdict = canChangeRole(members, userId, next);
  const target = members.find((m) => m.id === userId);
  if (!verdict.allowed) {
    if (verdict.reason === "no-op") return { changed: false, target: target! };
    throw membershipErrorFor(verdict.reason ?? "not-found");
  }
  await port.write(target!, next);
  return { changed: true, before: target! };
}
