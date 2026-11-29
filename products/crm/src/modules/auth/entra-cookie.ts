import { oauthCookieOptions } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { env } from "@/config/env";

/**
 * The one-time cookie the Entra flow carries `state`, `nonce` and the PKCE
 * verifier in. Named for this product, like `fennec_codefox_oauth`, so two
 * Codefox apps on sibling hostnames never read each other's login attempt.
 * Its attributes (`lax`, httpOnly, ten minutes) are the suite's
 * `oauthCookieOptions`; only the name and the `secure` decision are Fennec's.
 */
export const ENTRA_OAUTH_COOKIE = "fennec_entra_oauth";

export const entraCookieOptions = () => oauthCookieOptions(env().NODE_ENV === "production");
export const clearedEntraCookieOptions = () => ({ ...entraCookieOptions(), maxAge: 0 });
