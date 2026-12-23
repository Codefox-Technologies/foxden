import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { operatorDoorName, signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { workspaceName } from "@/lib/settings/workspace";
import { LIBRARY_APP_ID } from "@/lib/suite/app";

/** The flow is `@codefox/shared/auth/codefox-client`; what is here names this product. */
// The session and Codefox cookies are the kit's (`lib/auth/kit.ts`: `library_session`,
// `library_codefox_oauth`, `library_codefox_return`), and the direct doors' are in `direct.ts`.

/** The assertion client bound to Library's issuer and app id (`createCodefoxAuthClient`), or null while sign-in through Admin is off. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient(LIBRARY_APP_ID, codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/** The login page draws from this, and every start and callback route refuses a door it does not list. */
export function signInDoors(): SignInMethods {
  return signInMethods({
    codefox: codefoxAuthConfig() !== null,
    google: googleOidcConfig() !== null,
    entra: entraConfig() !== null,
    password: true,
  });
}

export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}

/**
 * Not when signing in through a door makes the first admin: `/setup` then links back to `/login`, so
 * sending them on would loop.
 */
export const loginWaitsForSetup = (door: FirstBootDoor): boolean => door.by !== "sign_in";

/**
 * The company Foxden Admin names, else the kind of door: a self-hosted team signs in to its own company's
 * Admin.
 */
export const codefoxDoorName = (): string => operatorDoorName(workspaceName(""));
