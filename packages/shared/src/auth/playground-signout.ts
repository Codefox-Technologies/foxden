/**
 * The words the playground's apps and its issuer share for one sign-out (Foxden playground).
 *
 * The playground is one host (`playground.codefox.ai`) with Cloud's issuer at `/`, Arctic at `/meet` and Corsac
 * at `/sign`. Signing out of any of them ends the visitor's session in the issuer and in every app, by the same
 * wire the hosted suite uses (OpenID Connect RP-Initiated and Back-Channel Logout with `sid`):
 * Corsac, a kit product, hears a `logout+jwt` on its back channel; Arctic's
 * session is a cookie it cannot revoke from a server call, so it hears the browser's broadcast cookie
 * (`SUITE_SIGNOUT_COOKIE`, `products/arctic/lib/suite.ts`) that the issuer sets for it.
 *
 * Pure, with no Next and no Node import: Cloud's routes, Corsac's rail and Arctic's rail all read it.
 */

/** The issuer's sign-out. A POST from any playground page: it asks a guest to confirm, then ends everything. */
export const PLAYGROUND_SIGN_OUT_PATH = "/sso/playground/logout";

/** Where a guest is asked first. A page, never an action: nothing is ended by opening it. */
export const PLAYGROUND_SIGN_OUT_CONFIRM_PATH = "/sso/playground/signout";

/**
 * The cookie the issuer sets on sign-out: the moment, in milliseconds. Any app signed in before it ends its
 * session on its next request. Arctic's `SUITE_SIGNOUT_COOKIE` is set to this name on the playground.
 */
export const PLAYGROUND_SIGNED_OUT_COOKIE = "codefox_playground_signed_out";

/** As long as the longest session an app holds (Arctic's JWT, 30 days), so a tab left shut that long is still ended. */
export const PLAYGROUND_SIGNED_OUT_MAX_AGE_SECONDS = 31 * 24 * 60 * 60;

/** A guest's placeholder address is under `.invalid` (RFC 2606), so it can never be mailed. */
export const PLAYGROUND_GUEST_EMAIL_DOMAIN = "guest.playground.invalid";

export function isPlaygroundGuestEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().endsWith(`@${PLAYGROUND_GUEST_EMAIL_DOMAIN}`);
}
