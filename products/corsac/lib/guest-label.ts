/**
 * Dependency-free, so a client component can take it. A guest's synthetic address must never be shown: a guest
 * is "Guest" wherever a person is named. Display only: the stored address and the names inside hash-chained
 * audit events are not touched.
 */
export const GUEST_EMAIL_DOMAIN = "guest.playground.invalid";

export const GUEST_LABEL = "Guest";

const normal = (email: string): string => email.trim().toLowerCase();

export function isGuestAddress(email: string | null | undefined): boolean {
  return !!email && normal(email).endsWith(`@${GUEST_EMAIL_DOMAIN}`);
}

/** The synthetic address's local part, which an existing guest row may hold as its name. */
const GUEST_HANDLE = /^guest-[0-9a-f]{8,}$/i;

/** A guest's address prefix says nothing a person chose. */
export function isGuestHandle(name: string | null | undefined): boolean {
  return !!name && GUEST_HANDLE.test(name.trim());
}

export function personLabel(name: string | null | undefined, email: string | null | undefined): string {
  if (isGuestAddress(email) || isGuestHandle(name)) return GUEST_LABEL;
  return name?.trim() || email || "";
}

/** Null for a guest's, which is never shown. */
export function shownAddress(email: string | null | undefined): string | null {
  return !email || isGuestAddress(email) ? null : email;
}

/** Just what follows for a guest, whose address is never shown. */
export function addressWith(email: string | null | undefined, extra?: string | null): string | undefined {
  const shown = shownAddress(email);
  return shown && extra ? `${shown} · ${extra}` : (shown ?? (extra || undefined));
}
