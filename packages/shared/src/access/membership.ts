/**
 * Membership invariants as pure predicates over a member snapshot. Products keep
 * the write and their own lock, and must re-check these under that lock.
 */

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
   * Absent reads as `person`, so a product that has no agents passes nothing.
   * A product that does MUST pass it: it is what `canChangeRole` reads to
   * refuse making an agent an admin.
   */
  kind?: MemberKind;
}

/** True for an agent row; a member with no `kind` is a person. */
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
 * Deactivated and invited admins don't count — else an org could demote its only working admin.
 * Nor does an agent: it never signs in to administer anything (§5b rule 1), so an agent left holding
 * `admin` by older data must not be what lets the last human admin step down.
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
 * Demotion refused only for the last active admin; self-demotion is allowed. Unchanged → `no-op`.
 * Promoting an agent to admin is refused (`agent-admin`), whoever asks: an admin agent would reach
 * every admin-only tool through the suite MCP server, where it also reads untrusted text. Demoting
 * an agent that somehow holds `admin` is allowed, since that only repairs the rule.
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

/** Deactivation refused for the last active admin — the same hole as demotion. */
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

/**
 * A refusal from a membership write, with the predicate's reason. Thrown by
 * `changeRoleLocked` (and free for a product's own active/deactivate path) so
 * every product catches one family instead of declaring its own.
 */
export class MembershipError extends Error {
  readonly reason: Exclude<MembershipRefusal, "no-op">;
  constructor(reason: Exclude<MembershipRefusal, "no-op">, message?: string) {
    super(message ?? MEMBERSHIP_ERROR_WORDS[reason]);
    this.name = "MembershipError";
    this.reason = reason;
  }
}

/** The change would leave nobody able to administer the organisation. The one class for it, suite-wide. */
export class LastAdminError extends MembershipError {
  constructor(message?: string) {
    super("last-admin", message);
    this.name = "LastAdminError";
  }
}

/** The change would make an agent an admin (§5b rule 2). */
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

/** The error for a refused verdict: `LastAdminError`, `AgentAdminError`, or a plain `MembershipError`. */
export function membershipErrorFor(reason: Exclude<MembershipRefusal, "no-op">): MembershipError {
  if (reason === "last-admin") return new LastAdminError();
  if (reason === "agent-admin") return new AgentAdminError();
  return new MembershipError(reason);
}

/**
 * What `changeRoleLocked` needs from a product, bound to ONE open transaction.
 * The product keeps its table, its lock key and its audit; this keeps the order.
 */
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
 * The one role write: lock, then read, then ask `canChangeRole`, then write.
 *
 * The lock is taken BEFORE the read: reading first would answer the last-admin
 * question against rows another transaction is about to change, which is the
 * failure the rule exists to prevent. An advisory lock rather than row locks,
 * because two admins demoting each other would each hold the other's row and
 * deadlock (Corsac's finding; every product took its device).
 *
 * Unchanged answers `{ changed: false }` with no write and no audit. Every
 * refusal throws a `MembershipError` (`LastAdminError`, `AgentAdminError`, or
 * reason `not-found`); a product maps it onto its own wire shape.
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
