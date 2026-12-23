import { oauthCookieOptions } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { env } from "@/config/env";

/**
 * The signed state names a nonce and this cookie holds it in the browser that went to Google, so a
 * callback URL forwarded to somebody else signs nobody in (login CSRF).
 */
export const GOOGLE_OAUTH_COOKIE = "fennec_google_oauth";

export const googleCookieOptions = () => oauthCookieOptions(env().NODE_ENV === "production");
export const clearedGoogleCookieOptions = () => ({ ...googleCookieOptions(), maxAge: 0 });
