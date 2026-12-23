/**
 * Codefox Admin as the master for a product's people (`PEOPLE_MANAGED_BY=admin`).
 * - Admin's grant sets the person's role, at each sign-in (`app_role`) and on a periodic fold of the feed.
 * - A live grant given AFTER a deactivation reactivates the person; an older one was already overruled and changes
 * nothing.
 * - Only a removal read from Admin just now switches a person off. Somebody the feed does not name, a failed read,
 * an empty feed or an Admin restored from an older backup change nobody, so a stale fold can never strip a team. A
 * removal counts only when written after Admin's mark (`switchOffAfter`).
 * - The product's last manager is kept, and named in `kept`.
 * - The product's own People doors refuse with `peopleChangeRefusal`.
 * Admin is never asked during a request. The product supplies the writes, so its last-admin lock and audit stay
 * there.
 */

import type { Role } from "./membership.ts";

/**
 * Without sign-in through Admin and the feed no grant could reach the product, and every People door would be
 * shut.
 */
export function peopleFromAdminIssues(v: {
  PEOPLE_MANAGED_BY: string;
  CODEFOX_AUTH_ISSUER?: string | undefined;
  CODEFOX_AUTH_ORIGIN?: string | undefined;
  CODEFOX_AUTH_FEED_SECRET?: string | undefined;
  ACCESS_ENFORCEMENT?: string | undefined;
}): string | null {
  if (v.PEOPLE_MANAGED_BY !== "admin") return null;
  const missing = [
    !v.CODEFOX_AUTH_ISSUER && "CODEFOX_AUTH_ISSUER",
    !v.CODEFOX_AUTH_ORIGIN && "CODEFOX_AUTH_ORIGIN (or CODEFOX_APEX)",
    !v.CODEFOX_AUTH_FEED_SECRET && "CODEFOX_AUTH_FEED_SECRET",
    v.ACCESS_ENFORCEMENT !== "enforce" && "ACCESS_ENFORCEMENT=enforce",
  ].filter(Boolean);
  if (missing.length === 0) return null;
  return `PEOPLE_MANAGED_BY=admin needs Codefox Admin connected; set ${missing.join(", ")}, or leave it blank for this product's own People page`;
}

/** The sentence every refused People door says. */
export function peopleChangeRefusal(adminPeopleUrl: string): string {
  return `People, their roles and their access are managed in Foxden Admin, at ${adminPeopleUrl}. Make the change there.`;
}

/**
 * For a product whose roles are `admin
 * member`. Null for any other word: an unknown word changes nobody.
 */
export function roleFromGrant(word: string | null | undefined): { role: Role } | null {
  return word === "admin" || word === "member" ? { role: word } : null;
}

/** A row the fold may change. `kind: "agent"` is never touched: an agent's role is fixed. */
export interface FoldMember {
  id: string;
  kind?: string | null;
  role: string;
  disabledAt?: Date | null;
}

/** What a grant means here: always a role, optionally more (Fennec's `seesTeam`). */
export interface FoldTarget {
  role: string;
}

/**
 * Who the fold changes, and to what: nobody without a live grant, never an agent, never an unknown word.
 * Promotions first, so moving the admin role between two people is not refused as removing the last admin.
 */
export function grantsToFold<M extends FoldMember, T extends FoldTarget>(
  members: readonly M[],
  granted: ReadonlyMap<string, string>,
  mapGrant: (word: string | undefined) => T | null,
  same: (member: M, to: T) => boolean = (m, to) => m.role === to.role,
): { userId: string; to: T }[] {
  const changes: { userId: string; to: T }[] = [];
  for (const m of members) {
    if (m.kind === "agent") continue;
    const to = mapGrant(granted.get(m.id));
    if (!to || same(m, to)) continue;
    changes.push({ userId: m.id, to });
  }
  return changes.sort((a, b) => Number(b.to.role === "admin") - Number(a.to.role === "admin"));
}

/** A deactivated person holding a live grant, in a known word, given after the deactivation. */
export function grantsToReactivate<M extends FoldMember>(
  members: readonly M[],
  grants: ReadonlyMap<string, { role: string; grantedAt: string }>,
  mapGrant: (word: string | undefined) => FoldTarget | null,
): string[] {
  return members
    .filter((m) => {
      const grant = m.kind !== "agent" && m.disabledAt ? grants.get(m.id) : undefined;
      return grant !== undefined && mapGrant(grant.role) !== null && Date.parse(grant.grantedAt) > m.disabledAt!.getTime();
    })
    .map((m) => m.id);
}

/**
 * A person still on whom Admin removed and who holds no live grant. `removed` is null when it was not read just
 * now: then nobody. Never an agent, since nothing here switches one back on.
 */
export function removalsToApply<M extends FoldMember>(
  members: readonly M[],
  removed: ReadonlyMap<string, unknown> | null,
  grants: ReadonlyMap<string, unknown>,
): string[] {
  if (!removed) return [];
  return members.filter((m) => m.kind !== "agent" && !m.disabledAt && removed.has(m.id) && !grants.has(m.id)).map((m) => m.id);
}

/** The write side a product lends the fold. Each call goes through the product's own People services. */
export interface PeopleFoldPort<M extends FoldMember, T extends FoldTarget> {
  listMembers(): Promise<readonly M[]>;
  /** `AccessRuntime.liveGrants()`, keyed by this product's user id. */
  liveGrants(): Promise<ReadonlyMap<string, { role: string; grantedAt: string }>>;
  mapGrant(word: string | undefined): T | null;
  same?(member: M, to: T): boolean;
  /** Throws the product's own refusal (last admin, agent) to keep the row; anything else propagates. */
  applyRole(userId: string, to: T): Promise<void>;
  reactivate(userId: string): Promise<void>;
  /** Who Admin has removed, or null when that was not read just now. Lent together with `deactivate`, or neither. */
  removals?(): Promise<ReadonlyMap<string, unknown> | null>;
  /** Switch the person off as the product's own People page would. Throws the product's refusal for its last manager. */
  deactivate?(userId: string): Promise<void>;
  /** Which thrown errors are the product's refusals (logged and skipped) rather than faults. */
  isRefusal(error: unknown): boolean;
  logger?: Pick<Console, "warn">;
}

export interface PeopleFoldResult {
  changed: number;
  refused: number;
  reactivated: number;
  /** People switched off because Admin removed them. */
  deactivated?: number;
  /** People Admin removed who are still on, because the product refused (its last manager). Reported, never dropped. */
  kept?: readonly string[];
}

/**
 * Reactivations, then roles, then removals, in that order: a manager named in a leaver's place is one before the
 * leaver goes.
 */
export async function foldPeopleFromAdmin<M extends FoldMember, T extends FoldTarget>(
  port: PeopleFoldPort<M, T>,
): Promise<PeopleFoldResult> {
  // First, so the grants read below are no older: a grant given back a moment ago is in both or in neither.
  const removed = port.removals && port.deactivate ? await port.removals() : null;
  const [members, grants] = await Promise.all([port.listMembers(), port.liveGrants()]);
  let reactivated = 0;
  for (const userId of grantsToReactivate(members, grants, (w) => port.mapGrant(w))) {
    await port.reactivate(userId);
    reactivated++;
  }
  const granted = new Map([...grants].map(([id, g]) => [id, g.role]));
  let changed = 0;
  let refused = 0;
  for (const { userId, to } of grantsToFold(members, granted, (w) => port.mapGrant(w), port.same?.bind(port))) {
    if (await applyFoldRole(port, userId, to)) changed++;
    else refused++;
  }
  if (!port.deactivate) return { changed, refused, reactivated };
  let deactivated = 0;
  const kept: string[] = [];
  for (const userId of removalsToApply(members, removed, grants)) {
    try {
      await port.deactivate(userId);
      deactivated++;
    } catch (e) {
      if (!port.isRefusal(e)) throw e;
      kept.push(userId);
      (port.logger ?? console).warn(`[people] ${userId} was removed in Foxden Admin and is still switched on here: ${(e as Error).message}`);
    }
  }
  return { changed, refused, reactivated, deactivated, kept };
}

/** At a Codefox sign-in: the assertion's `app_role` becomes the person's row. Returns whether it was applied. */
export async function foldSignInRole<M extends FoldMember, T extends FoldTarget>(
  port: Pick<PeopleFoldPort<M, T>, "mapGrant" | "applyRole" | "isRefusal" | "logger">,
  userId: string,
  appRole: string | null | undefined,
): Promise<boolean> {
  const to = port.mapGrant(appRole ?? undefined);
  return to ? applyFoldRole(port, userId, to) : false;
}

async function applyFoldRole<T extends FoldTarget>(
  port: Pick<PeopleFoldPort<FoldMember, T>, "applyRole" | "isRefusal" | "logger">,
  userId: string,
  to: T,
): Promise<boolean> {
  try {
    await port.applyRole(userId, to);
    return true;
  } catch (e) {
    if (!port.isRefusal(e)) throw e;
    (port.logger ?? console).warn(`[people] kept ${userId}'s role: Codefox Admin's ${to.role} was refused (${(e as Error).message})`);
    return false;
  }
}
