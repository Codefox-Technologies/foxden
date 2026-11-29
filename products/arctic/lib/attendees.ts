/**
 * Pure attendee-side helpers, split out so they can be unit-tested without
 * pulling in `server-only` or DB code. Two responsibilities:
 *
 *  - `isOrgEmail`: case-insensitive domain match against the connected user's
 *    org — the single source of truth for "is this attendee an insider?".
 *
 *  - `hydrateAttendeesFromUsers`: given a batch of `users` rows already fetched
 *    at a route boundary, fill in each attendee's `userId`, `displayName` (only
 *    when missing — calendar's name wins on conflict), and `image`. No I/O; the
 *    caller owns the SQL query so N+1s are impossible.
 */

export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

/**
 * Presentable name derived from an email's local part, for attendees whose
 * calendar entry carries no displayName: "john.smith@x" → "John Smith",
 * "mo@x" → "Mo". Dots/underscores/hyphens/plus split words; digits survive
 * ("dev2" → "Dev2"). Display-time fallback only — never persisted, so a later
 * real displayName (from calendar or a users row) always wins.
 */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0]?.trim() ?? "";
  if (!local) return email;
  const words = local.split(/[._+-]+/).filter(Boolean);
  if (words.length === 0) return email;
  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/**
 * True when `email`'s domain (case-insensitive) equals `ownDomain`. Kept as a
 * bare string check because Google returns emails, not User records; and
 * because the org id we cross-reference against IS the email domain.
 */
export function isOrgEmail(email: string, ownDomain: string): boolean {
  if (!email || !ownDomain) return false;
  return email.toLowerCase().endsWith(`@${ownDomain.toLowerCase()}`);
}

/**
 * Fill `userId` / `displayName` / `image` on each attendee from a matching
 * `users` row. Never overwrites a `displayName` that came from calendar — the
 * calendar's version is the human's chosen presentation on this event, so we
 * only fill it when it's missing. Attendees with no user hit pass through
 * unchanged so a legacy row stays legible.
 */
export function hydrateAttendeesFromUsers<
  A extends {
    email: string;
    displayName?: string;
    image?: string;
    userId?: string;
  },
>(attendees: A[], usersRows: UserRow[]): A[] {
  if (!attendees.length || !usersRows.length) return attendees;
  const byEmail = new Map(usersRows.map((u) => [u.email.toLowerCase(), u]));
  return attendees.map((a) => {
    const hit = byEmail.get(a.email.toLowerCase());
    if (!hit) return a;
    return {
      ...a,
      userId: a.userId ?? hit.id,
      displayName: a.displayName ?? hit.name ?? undefined,
      image: a.image ?? hit.image ?? undefined,
    };
  });
}
