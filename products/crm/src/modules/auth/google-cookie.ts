import { oauthCookieOptions } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { env } from "@/config/env";

/**
 * The one-time cookie a Google sign-in keeps its nonce in, the sibling of
 * `fennec_entra_oauth`. The signed state names the nonce and this cookie holds
 * it in the browser that went to Google, so a callback URL forwarded to
 * somebody else signs nobody in (login-CSRF). The suite's attributes
 * (`oauthCookieOptions`); only the name and the `secure` decision are Fennec's.
 */
export const GOOGLE_OAUTH_COOKIE = "fennec_google_oauth";

export const googleCookieOptions = () => oauthCookieOptions(env().NODE_ENV === "production");
export const clearedGoogleCookieOptions = () => ({ ...googleCookieOptions(), maxAge: 0 });
