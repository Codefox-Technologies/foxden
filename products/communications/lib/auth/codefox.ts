import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import { createCodefoxAuthClient } from "@codefox/shared/auth/codefox-client.ts";
import { signInMethods, type SignInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { codefoxAuthConfig, config } from "@/lib/config";

export const CODEFOX_OAUTH_COOKIE = "communications_codefox_oauth";
/** Where to land after central sign-in — `@codefox/shared/auth/return-path`. */
export const CODEFOX_RETURN_COOKIE = "communications_codefox_return";

/** The doors the sign-in page draws: Codefox when connected, and always the password (the break-glass door). */
export function signInDoors(): SignInMethods {
  return signInMethods({ codefox: codefoxAuthConfig() !== null, password: true });
}

export type PasswordDoor = "form" | "link" | "none";
export function passwordDoor(codefox: boolean, passwordAccounts: boolean): PasswordDoor {
  if (!codefox) return "form";
  return passwordAccounts ? "link" : "none";
}

export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("communications", codefoxAuthConfig(), config().CODEFOX_AUTH_FEED_SECRET);
}
