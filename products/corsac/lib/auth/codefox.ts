import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { playgroundOn } from "@/lib/playground";

/** `null` when central sign-in is not configured, so callers fail closed. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("corsac", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/**
 * With Codefox configured, direct Google and Microsoft go dark. The password door is the break-glass one and
 * stays everywhere but the playground. The login page draws from this, and the direct and password routes
 * refuse on it.
 */
export function signInDoors() {
  return signInMethods({
    codefox: codefoxAuthConfig() !== null,
    google: googleOidcConfig() !== null,
    entra: entraConfig() !== null,
    password: !playgroundOn(),
  });
}

/**
 * With a door that proves the address, the first admin is `SEED_OWNER_EMAIL` signing in through it, or nobody
 * until that is set; with none, `/setup`'s password form.
 */
export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}
