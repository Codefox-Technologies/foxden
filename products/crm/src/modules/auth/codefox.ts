import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import {
  clearedCodefoxCookieOptions as clearedOptions,
  codefoxCookieOptions as options,
  createCodefoxAuthClient,
} from "@codefox/shared/auth/codefox-client.ts";
import { codefoxAuthConfig, env } from "@/config/env";

/**
 * This product's half of central sign-in through Codefox Admin. The flow —
 * PKCE, the state cookie's shape, the authorize URL, replay bookkeeping — is
 * `@codefox/shared/auth/codefox-client`, one copy for every relying party.
 * What lives here is only what names this product: the cookie, whether it is
 * `secure`, and the assertion client bound to its app id.
 */

export const CODEFOX_OAUTH_COOKIE = "fennec_codefox_oauth";

export const codefoxCookieOptions = () => options(env().NODE_ENV === "production");
export const clearedCodefoxCookieOptions = () => clearedOptions(env().NODE_ENV === "production");

/** The shared assertion client, bound to this app's issuer and id by
 *  `createCodefoxAuthClient`. Returns `null` when central sign-in is not
 *  configured, so callers fail closed. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("fennec", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}
