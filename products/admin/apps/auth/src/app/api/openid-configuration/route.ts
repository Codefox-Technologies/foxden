import { NextResponse } from "next/server";
import {
  ASSERTION_ALG,
  ASSERTION_TYP,
} from "@codefox/shared/assertions/types.ts";
import { env } from "@/config/env";

/**
 * OpenID discovery. **Advertise only what this issuer does**: a client library adapts to this document, and
 * fails late on anything it names wrongly. Left out on purpose:
 * - **`userinfo_endpoint`**: the assertion carries every claim an app gets.
 * - **`refresh_token`**: the app mints its OWN session, and signing in again reads the grant floor again. A
 * refresh token would keep access after a revocation.
 * - **`nonce`**: PKCE already binds the code to the client that asked for it.
 * - **A client secret** (`["none"]`): these are public clients, and the code is bound to `(client_id,
 * redirect_uri, code_challenge)` and burned on first use. The stored `link_secret` is not a client secret.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  // Byte-identical to what `signAssertion` puts in `iss`: a verifier compares the two strings exactly.
  const issuer = env().APP_ORIGIN.replace(/\/+$/, "");

  return NextResponse.json(
    {
      issuer,
      authorization_endpoint: `${issuer}/api/authorize`,
      token_endpoint: `${issuer}/api/token`,
      end_session_endpoint: `${issuer}/api/end-session`,
      backchannel_logout_supported: true,
      backchannel_logout_session_supported: true,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      // S256 only: `/api/authorize` refuses `plain`, and an absent method never defaults.
      code_challenge_methods_supported: ["S256"],
      id_token_signing_alg_values_supported: [ASSERTION_ALG],
      subject_types_supported: ["public"],
      scopes_supported: ["openid"],
      token_endpoint_auth_methods_supported: ["none"],
      claims_supported: [
        "iss",
        "aud",
        "sub",
        "jti",
        "iat",
        "exp",
        "email",
        "name",
        "orgId",
        "app_user_id",
        "app_role",
        "grants",
        "sid",
        // When the person last actually signed in here, for a product's step-up. Absent on a code minted before Admin
        // recorded it.
        "auth_time",
      ],
      // Not in the spec: the header `typ` this issuer pins, and that assertions are single-use.
      "x-codefox-assertion-typ": ASSERTION_TYP,
      "x-codefox-assertion-single-use": true,
    },
    {
      headers: {
        // Matches the JWKS cache age.
        "cache-control": "public, max-age=300, must-revalidate",
      },
    },
  );
}
