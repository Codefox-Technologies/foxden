import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { playgroundOn } from "@/lib/playground";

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
  return createCodefoxAuthClient("corsac", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/** Which doors this instance opens — the rule is `@codefox/shared/auth/sign-in-methods`:
 *  with Codefox configured, direct Google and Microsoft go dark (Admin offers them); the
 *  password door is the break-glass one and stays everywhere but the
 *  playground, which signs in with Codefox alone (its accounts are Cloud's and
 *  have no password here; lib/playground.ts). The login page draws from this,
 *  and the Google and Microsoft routes and the password routes refuse on it. */
export function signInDoors() {
  return signInMethods({
    codefox: codefoxAuthConfig() !== null,
    google: googleOidcConfig() !== null,
    entra: entraConfig() !== null,
    password: !playgroundOn(),
  });
}

/** How this install makes its first admin (`@codefox/shared/auth/first-owner`): with a door that proves the address
 *  (Codefox, Google or Microsoft), by `SEED_OWNER_EMAIL` signing in through it, or by nobody until that is set; with neither,
 *  by `/setup`'s password form, the only first boot that still asks for a password. */
export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}
