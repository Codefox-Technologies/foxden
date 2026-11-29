/**
 * How a playground guest reads on a screen. Pure and dependency-free, so a client
 * component can take it.
 *
 * Cloud files a guest ("Try without an account") under a synthetic address that can
 * never be delivered to. It keeps people distinct in the database and is never a thing
 * to show: a guest is "Guest" wherever a person is named. Display only; the stored
 * address, and the names inside the hash-chained audit events, are not touched.
 */
export const GUEST_EMAIL_DOMAIN = "guest.playground.invalid";

/** What a guest is called on every screen. */
export const GUEST_LABEL = "Guest";

const normal = (email: string): string => email.trim().toLowerCase();

export function isGuestAddress(email: string | null | undefined): boolean {
  return !!email && normal(email).endsWith(`@${GUEST_EMAIL_DOMAIN}`);
}

/** A name that is only the synthetic address's local part (what an existing guest row may hold). */
const GUEST_HANDLE = /^guest-[0-9a-f]{8,}$/i;

/** True when `name` is a guest's address prefix, which says nothing a person chose. */
export function isGuestHandle(name: string | null | undefined): boolean {
  return !!name && GUEST_HANDLE.test(name.trim());
}

/** The synthetic address wherever it appears inside a longer string. */
const GUEST_ADDRESS_IN_TEXT = new RegExp(`[A-Za-z0-9._%+-]+@${GUEST_EMAIL_DOMAIN.replaceAll(".", "\\.")}`, "gi");

/** `text` with any guest address in it replaced by "Guest". */
export function scrubGuest(text: string): string {
  return text.replace(GUEST_ADDRESS_IN_TEXT, GUEST_LABEL);
}

/** What to call a person: their name, else their address, and "Guest" for a guest either way. */
export function personLabel(name: string | null | undefined, email: string | null | undefined): string {
  if (isGuestAddress(email) || isGuestHandle(name)) return GUEST_LABEL;
  return name?.trim() || email || "";
}

/** An address to print, or null for a guest's (which is never shown). */
export function shownAddress(email: string | null | undefined): string | null {
  return !email || isGuestAddress(email) ? null : email;
}

/** An address with what follows it ("a@b.c · Signer"), or just what follows for a guest, whose address is never shown. */
export function addressWith(email: string | null | undefined, extra?: string | null): string | undefined {
  const shown = shownAddress(email);
  return shown && extra ? `${shown} · ${extra}` : (shown ?? (extra || undefined));
}
