export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

/** For display only, never stored, so a real displayName from the calendar or a users row always wins. */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0]?.trim() ?? "";
  if (!local) return email;
  const words = local.split(/[._+-]+/).filter(Boolean);
  if (words.length === 0) return email;
  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** A string check, because Google returns emails and the org id is the email domain. */
export function isOrgEmail(email: string, ownDomain: string): boolean {
  if (!email || !ownDomain) return false;
  return email.toLowerCase().endsWith(`@${ownDomain.toLowerCase()}`);
}

/** Never overwrites a `displayName` from the calendar: that is how the person chose to appear on this event. */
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
