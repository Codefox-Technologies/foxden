import { oauthCookieOptions as options } from "@codefox/shared/auth/oauth-state-cookie.ts";
import { env } from "@/lib/config/env";

/** The Google state cookie — shape and rules in
 *  `@codefox/shared/auth/oauth-state-cookie`; only the name and the
 *  `secure` decision are this product's. */
export const OAUTH_COOKIE = "corsac_oauth";
/** The Microsoft door's state cookie (state, nonce and PKCE verifier, `packEntraState`); same options. */
export const ENTRA_OAUTH_COOKIE = "corsac_entra_oauth";

export const oauthCookieOptions = () => options(env().BASE_URL.startsWith("https"));
