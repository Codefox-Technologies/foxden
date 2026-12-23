import { oauthCookieOptions } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { env } from "@/config/env";

/**
 * Holds `state`, `nonce` and the PKCE verifier. Named for this product, so two apps on sibling hostnames
 * never read each other's login attempt.
 */
export const ENTRA_OAUTH_COOKIE = "fennec_entra_oauth";

export const entraCookieOptions = () => oauthCookieOptions(env().NODE_ENV === "production");
export const clearedEntraCookieOptions = () => ({ ...entraCookieOptions(), maxAge: 0 });
