import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, entraConfig, env, googleOidcConfig } from "@/lib/config/env";

/** The shared assertion client, bound to this app's issuer and id by
 *  `createCodefoxAuthClient`. Returns `null` when central sign-in is not
 *  configured, so callers fail closed. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("pampas", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/**
 * With Codefox configured, direct Google and Microsoft go dark; the password door is the break-glass one
 * and always stays.
 */
export function signInDoors() {
  return signInMethods({
    codefox: codefoxAuthConfig() !== null,
    google: googleOidcConfig() !== null,
    entra: entraConfig() !== null,
    password: true,
  });
}

/** How this install makes its first admin (`@codefox/shared/auth/first-owner`): with a door that proves the address
 *  (Codefox, Google or Microsoft), by `SEED_OWNER_EMAIL` signing in through it, or by nobody until that is set; with neither,
 *  by `/setup`'s password form, the only first boot that still asks for a password. */
export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}
