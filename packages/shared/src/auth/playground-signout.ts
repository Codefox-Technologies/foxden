/**
 * What the playground's apps and its issuer share so one sign-out ends the visitor's session everywhere. Arctic's
 * session is a cookie a server call cannot revoke, so it reads the cookie the issuer sets instead. No Next or Node
 * import.
 */

/** A POST: it asks a guest to confirm, then ends everything. */
export const PLAYGROUND_SIGN_OUT_PATH = "/sso/playground/logout";

/** Where a guest is asked first. A page, never an action: nothing is ended by opening it. */
export const PLAYGROUND_SIGN_OUT_CONFIRM_PATH = "/sso/playground/signout";

/** The moment of sign-out, in milliseconds. An app signed in before it ends its session on its next request. */
export const PLAYGROUND_SIGNED_OUT_COOKIE = "codefox_playground_signed_out";

/** As long as the longest session an app holds (Arctic's JWT, 30 days), so a tab left shut that long is still ended. */
export const PLAYGROUND_SIGNED_OUT_MAX_AGE_SECONDS = 31 * 24 * 60 * 60;

/** A guest's placeholder address is under `.invalid` (RFC 2606), so it can never be mailed. */
export const PLAYGROUND_GUEST_EMAIL_DOMAIN = "guest.playground.invalid";

export function isPlaygroundGuestEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().endsWith(`@${PLAYGROUND_GUEST_EMAIL_DOMAIN}`);
}
