/**
 * Rights in a space (Library): what a member may do there, beside the ladder that
 * decides who reads it. Pure predicates like `membership.ts`; Library keeps the
 * `space_members` rows and its own lock, and must re-check these under that lock.
 * Its words live in `copy.ts`.
 */

import type { MemberStatus } from "./membership.ts";
import { effectiveVisibility, visibleVisibilitiesFor, type Viewer } from "./visibility.ts";

/** Strings, not ordinals: written to SQL text columns, URLs and JSON. */
export type SpaceRight = "read" | "edit" | "manage";

/** Least first: each right includes every one before it. */
export const SPACE_RIGHTS: readonly SpaceRight[] = ["read", "edit", "manage"];

export function isSpaceRight(value: unknown): value is SpaceRight {
  return typeof value === "string" && (SPACE_RIGHTS as readonly string[]).includes(value);
}

/** Takes the stored value as it is: none, or a string that is not a right, includes nothing. */
export function spaceRightIncludes(held: string | null | undefined, needed: SpaceRight): boolean {
  return isSpaceRight(held) && SPACE_RIGHTS.indexOf(held) >= SPACE_RIGHTS.indexOf(needed);
}

/** Org scoping is NOT checked here, as for `Shareable`. */
export interface SpaceAccess {
  /** The space's rung. No legacy era, so an unknown value folds to `private`. */
  visibility: string | null | undefined;
  /** The viewer's own `space_members` right, or null for no row. */
  memberRight: string | null | undefined;
}

/**
 * A row gives its right. Without one the ladder gives read, through `visibleVisibilitiesFor`.
 * An org admin manages every space it reads (product owner: managing access
 * inside your own organisation is the admin's job), so on `org` and `admins` it holds
 * manage, row or not. A `private` space stays its members' alone: an admin gets nothing there.
 */
export function spaceRightFor(space: SpaceAccess, viewer: Pick<Viewer, "role">): SpaceRight | null {
  const level = effectiveVisibility(space.visibility, "private");
  const reads = visibleVisibilitiesFor(viewer).includes(level);
  if (reads && viewer.role === "admin") return "manage";
  if (isSpaceRight(space.memberRight)) return space.memberRight;
  return reads ? "read" : null;
}

export interface SpaceMember {
  id: string;
  right: SpaceRight;
  /** The person's status in the org, not in the space. */
  status: MemberStatus;
  /** An agent identity: may hold any right, never counts as a person. */
  agent: boolean;
}

/** Deactivated, invited and agent managers don't count: only a person who can act governs. */
function humanManagers(members: readonly SpaceMember[]): SpaceMember[] {
  return members.filter((m) => m.right === "manage" && m.status === "active" && !m.agent);
}

/** The invariant every space keeps. A new space's first rows must pass it, an agent's included. */
export function hasHumanManager(members: readonly SpaceMember[]): boolean {
  return humanManagers(members).length > 0;
}

export function isLastHumanManager(members: readonly SpaceMember[], userId: string): boolean {
  const managers = humanManagers(members);
  return managers.length === 1 && managers[0]!.id === userId;
}

export type SpaceRightRefusal = "last-human-manager" | "no-op";

export interface SpaceRightVerdict {
  allowed: boolean;
  /** Set exactly when `allowed` is false. */
  reason?: SpaceRightRefusal;
}

/**
 * Giving someone a right, changing it, or taking it away (`next` null). Stepping
 * down is allowed once a second person manages; an agent manager is no cover.
 * Unchanged → `no-op`.
 */
export function canSetSpaceRight(
  members: readonly SpaceMember[],
  userId: string,
  next: SpaceRight | null,
): SpaceRightVerdict {
  const current = members.find((m) => m.id === userId)?.right ?? null;
  if (current === next) return { allowed: false, reason: "no-op" };
  if (current === "manage" && isLastHumanManager(members, userId)) {
    return { allowed: false, reason: "last-human-manager" };
  }
  return { allowed: true };
}
