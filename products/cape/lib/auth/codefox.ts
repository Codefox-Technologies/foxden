import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, env } from "@/lib/config/env";

export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("cape", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/**
 * The password door is always open: it is the break-glass one, and the first admin's. Cape has no Google sign-in
 * route.
 */
export function signInDoors() {
  return signInMethods({ codefox: codefoxAuthConfig() !== null, google: false, password: true });
}

export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}
