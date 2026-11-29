import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, env } from "@/lib/config/env";

/**
 * This product's half of central sign-in through Codefox Admin. The flow —
 * PKCE, the state cookie's shape, the authorize URL, replay bookkeeping — is
 * `@codefox/shared/auth/codefox-client`, one copy for every relying party.
 * What lives here is only what names this product: the assertion client bound
 * to its app id and its door rule. The cookies are the kit's (`lib/auth/kit.ts`).
 */

/** The shared assertion client, bound to this app's issuer and id by
 *  `createCodefoxAuthClient`. Returns `null` when central sign-in is not
 *  configured, so callers fail closed. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("cape", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/** Which doors this instance opens — the rule is `@codefox/shared/auth/sign-in-methods`:
 *  Codefox when configured, and the password door always (the break-glass one,
 *  and the founder's). No direct Google: Cape has no Google sign-in route. */
export function signInDoors() {
  return signInMethods({ codefox: codefoxAuthConfig() !== null, google: false, password: true });
}

/**
 * How this install makes its first admin (`@codefox/shared/auth/first-owner`): with Codefox sign-in configured, by
 * `SEED_OWNER_EMAIL` signing in (`sign_in`), or by nobody until it is set (`no_owner`); without it, by the password
 * form at `/setup?token=…` (`password`), the only first boot that still asks for a password.
 */
export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}
