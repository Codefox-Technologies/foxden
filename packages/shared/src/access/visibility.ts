/**
 * The sharing ladder — one definition of "who can see this" for every product.
 * Dependency-free: imported by three Next apps, an Edge runtime and a SQLite
 * query builder. Its words live in `copy.ts`.
 */

import type { OrgRole } from "../tenancy/domains.ts";

/** Strings, not ordinals: written to SQL text columns, URLs and JSON. */
export type Visibility = "org" | "admins" | "private";

/** Widest first — the order every picker must present. */
export const VISIBILITY_ORDER: readonly Visibility[] = ["org", "admins", "private"];

export function isVisibility(value: unknown): value is Visibility {
  return typeof value === "string" && (VISIBILITY_ORDER as readonly string[]).includes(value);
}

/**
 * Every read path must go through this. NULL/unknown folds to `org` to preserve
 * pre-column rows (Arctic's legacy reading); a fresh column may pass a tighter fallback.
 */
export function effectiveVisibility(
  value: string | null | undefined,
  fallback: Visibility = "org",
): Visibility {
  return isVisibility(value) ? value : fallback;
}

/** Email is optional — internal callers have none, and fail closed. */
export interface Viewer {
  id: string | undefined;
  role: OrgRole;
  email?: string | null;
}

/** Org scoping is NOT checked here — it is enforced in each product's query. */
export interface Shareable {
  visibility: string | null | undefined;
  /** Null for legacy/system-created rows. */
  ownerId: string | null | undefined;
  /** Counterparties keep access at every level, including `private`. */
  participantEmails?: readonly string[] | null;
}

/**
 * `org`: every member. `admins`: owner, admins, participants. `private`: owner and
 * participants — no admin override, by design. Fails closed on no id / no email.
 */
export function canView(item: Shareable, viewer: Viewer, legacyFallback: Visibility = "org"): boolean {
  const level = effectiveVisibility(item.visibility, legacyFallback);
  if (level === "org") return true;

  // Truthiness guard: two nulls must never be "the same person".
  if (viewer.id && item.ownerId && viewer.id === item.ownerId) return true;

  if (level === "admins" && viewer.role === "admin") return true;

  return isParticipant(item, viewer.email);
}

/** Case-insensitive, trimmed; a missing address is never a match. The one place membership is decided. */
export function includesEmail(
  emails: readonly string[] | null | undefined,
  email: string | null | undefined,
): boolean {
  if (!email) return false;
  const needle = email.trim().toLowerCase();
  if (!needle) return false;
  return (emails ?? []).some((e) => e.trim().toLowerCase() === needle);
}

export function isParticipant(item: Shareable, email: string | null | undefined): boolean {
  return includesEmail(item.participantEmails, email);
}

/**
 * Levels a `where visibility in (...)` arm may match without ownership or
 * participation. `private` is never here, for anyone.
 */
export function visibleVisibilitiesFor(viewer: Pick<Viewer, "role">): Visibility[] {
  return viewer.role === "admin" ? ["org", "admins"] : ["org"];
}
