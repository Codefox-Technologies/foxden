import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { firstBootDoor, type FirstBootDoor } from "@codefox/shared/auth/first-owner.ts";
import { signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, env, googleOidcConfig } from "@/lib/config/env";

/**
 * Null when this install runs alone; callers then fail closed with `not_configured`. `linkSecret` is the
 * feed secret: Admin's `/api/link` authenticates the link report with it.
 */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("sechura", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}

export interface SechuraDoors extends SignInMethods {
  /** The staff email link: dark under Codefox (Admin carries its own). */
  magicLink: boolean;
}

/**
 * With Codefox configured, Admin is the one federated door: the direct Google, Entra and OIDC doors and
 * the staff email link go dark, and their routes refuse. The break-glass password always stays. The client
 * portal's sign-in is not a staff door.
 */
export function signInDoors(): SechuraDoors {
  const methods = signInMethods({
    codefox: codefoxAuthConfig() !== null,
    google: googleOidcConfig() !== null,
    entra: true,
    otherDirect: true,
    password: true,
  });
  return { ...methods, magicLink: methods.otherDirect };
}

export function providerDoorOpen(kind: "oidc" | "entra", doors: SechuraDoors = signInDoors()): boolean {
  return kind === "entra" ? doors.entra : doors.otherDirect;
}

/** Anybody else signing in first is refused `setup_required`. */
export function firstBoot(): FirstBootDoor {
  return firstBootDoor(signInDoors(), env().SEED_OWNER_EMAIL);
}
