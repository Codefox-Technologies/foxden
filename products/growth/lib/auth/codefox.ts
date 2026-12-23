import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { operatorDoorLabel, signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { workspaceName } from "@/lib/settings/workspace";

export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("growth", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

export function signInDoors(): SignInMethods {
  return signInMethods({ codefox: codefoxAuthConfig() !== null, google: false, entra: false, password: true });
}

export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}

/**
 * Whether `/login` sends a signed-out visitor on to `/setup` while nobody exists. Not when signing in through Admin
 * makes the first manager: `/setup` then links to Admin's door, and the two pages would loop.
 */
export const loginWaitsForSetup = (door: FirstBootDoor): boolean => door.by !== "sign_in";

export const codefoxDoorLabel = (): string => operatorDoorLabel(workspaceName(""));
