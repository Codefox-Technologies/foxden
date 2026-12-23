import type { AssertionClient } from "@codefox/shared/assertions/types.ts";
import {
  clearedCodefoxCookieOptions as clearedOptions,
  codefoxCookieOptions as options,
  createCodefoxAuthClient,
} from "@codefox/shared/auth/codefox-client.ts";
import { codefoxAuthConfig, env } from "@/config/env";

export const CODEFOX_OAUTH_COOKIE = "fennec_codefox_oauth";

export const codefoxCookieOptions = () => options(env().NODE_ENV === "production");
export const clearedCodefoxCookieOptions = () => clearedOptions(env().NODE_ENV === "production");

/** `null` when central sign-in is not configured, so callers fail closed. */
export function codefoxAuthClient(): AssertionClient | null {
  return createCodefoxAuthClient("fennec", codefoxAuthConfig(), env().CODEFOX_AUTH_FEED_SECRET);
}
