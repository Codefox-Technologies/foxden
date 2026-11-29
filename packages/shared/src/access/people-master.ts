/**
 * Codefox Admin as the master for a product's people (`PEOPLE_MANAGED_BY=admin`).
 *
 * Fennec built this first (FNC-497); this is its pure half, lifted so every
 * product folds Admin's grants the same way. With the key set to `admin`:
 *
 * - **Admin decides the role.** The word Admin grants for this product becomes
 *   the person's row, at each Codefox sign-in (the assertion's `app_role`) and
 *   on a periodic fold of the feed's live grants.
 * - **Admin switches people back on.** A person the product deactivated is
 *   reactivated by a live grant given AFTER that deactivation; an older grant
 *   is the one the product already overruled and changes nothing.
 * - **Admin taking access away deactivates nobody here.** That is the access
 *   feed's enforcement (`decideAccess`), which denies without touching the row,
 *   so an empty or stale fold can never strip a team.
 * - **The product's own People doors refuse** with `peopleChangeRefusal`.
 *
 * What does not change: each product keeps its own users table and its own
 * session, enforces its own `users.role`, and runs alone with the key unset.
 * Admin is never asked anything during a request (Admin invariant 1); the
 * fold reads the feed the product already polls.
 *
 * The product supplies the write side (`PeopleFoldPort`), so its last-admin
 * lock and audit trail stay where they are. No tables here, and no zod: the
 * env key is `peopleManagedByShape` in `../env/index.ts`.
 */

import type { Role } from "./membership.ts";

/**
 * What `PEOPLE_MANAGED_BY=admin` needs before it can boot. Without sign-in
 * through Admin and the feed, no grant could ever reach the product and every
 * People door would be shut with nothing on the other side.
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

/** The sentence every refused People door says, naming where to go instead. */
export function peopleChangeRefusal(adminPeopleUrl: string): string {
  return `People, their roles and their access are managed in Foxden Admin, at ${adminPeopleUrl}. Make the change there.`;
}

/**
 * The plain mapping for a product whose roles are the suite's `admin | member`.
 * Null for any other word: an unknown word changes nobody. A product with more
 * (Fennec's `manager`) writes its own.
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
 * Who the fold changes, and to what (pure). Nobody Admin holds no live grant
 * for; never an agent; never a word the product has no meaning for.
 * Promotions first, so Admin moving the admin badge from one person to another
 * is not refused as removing the last admin.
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

/**
 * Who Admin switches back on (pure): a deactivated person holding a live grant,
 * in a word the product has a meaning for, given after the deactivation.
 */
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
  /** Which thrown errors are the product's refusals (logged and skipped) rather than faults. */
  isRefusal(error: unknown): boolean;
  logger?: Pick<Console, "warn">;
}

export interface PeopleFoldResult {
  changed: number;
  refused: number;
  reactivated: number;
}

/** The periodic fold: reactivations first, then every role brought to what Admin's live grant names. */
export async function foldPeopleFromAdmin<M extends FoldMember, T extends FoldTarget>(
  port: PeopleFoldPort<M, T>,
): Promise<PeopleFoldResult> {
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
  return { changed, refused, reactivated };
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
