import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { operatorDoorName, signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { workspaceName } from "@/lib/settings/workspace";
import { LIBRARY_APP_ID } from "@/lib/suite/app";

/**
 * Library's half of sign-in through Foxden Admin and the door rule. The flow (PKCE, the state cookie,
 * the authorize URL, replay) is `@codefox/shared/auth/codefox-client`; what is here names this product.
 */
// The session and Codefox cookies are the kit's (`lib/auth/kit.ts`: `library_session`,
// `library_codefox_oauth`, `library_codefox_return`).
/** The direct doors' one-time state cookies (standalone only). */
export const GOOGLE_OAUTH_COOKIE = "library_google_oauth";
export const ENTRA_OAUTH_COOKIE = "library_entra_oauth";
/** Where a direct door returns to (`?next=`, a same-origin path), kept across the round trip as Codefox's is. */
export const SSO_RETURN_COOKIE = "library_sso_return";


/** The assertion client bound to Library's issuer and app id (`createCodefoxAuthClient`), or null while sign-in through Admin is off. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient(LIBRARY_APP_ID, codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

/**
 * Which doors this instance draws (`@codefox/shared/auth/sign-in-methods`): paired with Admin, Codefox
 * and password; standalone, Google and Microsoft where configured, and password. The login page draws
 * from this and every start and callback route refuses a door it says is dark.
 */
export function signInDoors(): SignInMethods {
  return signInMethods({
    codefox: codefoxAuthConfig() !== null,
    google: googleOidcConfig() !== null,
    entra: entraConfig() !== null,
    password: true,
  });
}

/** How this install makes its first admin: a proving door and `SEED_OWNER_EMAIL`, or `/setup`'s password form. */
export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}

/**
 * Whether `/login` sends a visitor on to `/setup` while nobody exists. Not when signing in through a
 * door makes the first admin: `/setup` then names the owner and links back to `/login`, so sending
 * them on would loop, and the door would never be drawn.
 */
export const loginWaitsForSetup = (door: FirstBootDoor): boolean => door.by !== "sign_in";

/**
 * What the Codefox door is called on Library's screens: the company Foxden Admin names (Company), else the kind of
 * door. A self-hosted team signs in to its own company's Admin, so "Codefox" named nobody they know.
 */
export const codefoxDoorName = (): string => operatorDoorName(workspaceName(""));
