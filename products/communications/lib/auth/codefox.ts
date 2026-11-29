import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, config } from "@/lib/config";

/**
 * This product's half of "Sign in with Codefox". The flow — PKCE, the state cookie, the authorize URL, verifying
 * the callback, replay — is `@codefox/shared/auth/codefox-client` and `codefox-callback`; what lives here is only
 * what names this product: its cookies, whether they are `secure`, and the assertion client bound to its app id.
 */

export const CODEFOX_OAUTH_COOKIE = "communications_codefox_oauth";
/** Where to land after central sign-in — `@codefox/shared/auth/return-path`. */
export const CODEFOX_RETURN_COOKIE = "communications_codefox_return";

/** The doors the sign-in page draws: Codefox when connected, and always the password (the break-glass door). */
export function signInDoors(): SignInMethods {
  return signInMethods({ codefox: codefoxAuthConfig() !== null, password: true });
}

/**
 * How the sign-in page offers the password. Not connected to Admin, the password is the way in: the form, always.
 * Connected, "Continue with" Admin leads, and the people Admin added have no password here, so the form would only
 * mislead them: it sits behind a quieter "Sign in with a password" link while any active person still holds one
 * (the break-glass owner `scripts/provision-user.ts` creates), and is not drawn at all when nobody does.
 */
export type PasswordDoor = "form" | "link" | "none";
export function passwordDoor(codefox: boolean, passwordAccounts: boolean): PasswordDoor {
  if (!codefox) return "form";
  return passwordAccounts ? "link" : "none";
}

/**
 * The shared assertion client, bound to this app's issuer and id by `createCodefoxAuthClient`, or
 * `null` when central sign-in is not configured, so callers fail closed. `linkSecret` is the per-app
 * feed secret Admin already mints (FEED_SECRET_COMMUNICATIONS); absent, `redeem` still works and
 * the link report refuses.
 */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("communications", codefoxAuthConfig(), config().CODEFOX_AUTH_FEED_SECRET);
}
