import { NextResponse } from "next/server";
import {
  ASSERTION_ALG,
  ASSERTION_TYP,
} from "@codefox/shared/assertions/types.ts";
import { env } from "@/config/env";

/**
 * `GET /.well-known/openid-configuration` (rewritten here — see
 * `next.config.mjs`, the same way the JWKS is).
 *
 * **Why an estate with a closed client registry publishes discovery at all.**
 * Every consuming app currently hand-writes its client leg — the authorize
 * redirect, the PKCE pair, the code exchange, the claim checks. A discovery
 * document is what lets that be a *configured* library instead: point
 * `openid-client` (or any conformant RP) at this issuer and it derives the
 * endpoints, the signing algorithm and the PKCE requirement from here. The
 * document is therefore not paperwork; it is the precondition for deleting
 * four copies of the same login code.
 *
 * **Everything below is asserted, not aspirational.** A discovery document a
 * client library reads and adapts to is a contract: advertising a capability
 * this issuer does not have produces a client that fails at the third step
 * instead of the first. So the list is exactly what
 * the assertion contract freezes, and the deliberate omissions are as
 * load-bearing as the entries:
 *
 *  - **No `userinfo_endpoint`.** There isn't one. The assertion carries every
 *    claim an app gets (`email`, `name`, `orgId`, `app_role`, `grants`), and a
 *    120-second single-use token is not a credential you go back to a server
 *    with. Advertising one would make a conformant client try.
 *  - **No `refresh_token`.** By design: the app mints its OWN session from the
 *    assertion, and re-authentication is a fresh trip through `/api/authorize`
 *    where the grant floor is re-read. A refresh token would be a way to keep
 *    holding access after a grant was revoked.
 *  - **`nonce` is absent, and that is a decision.** In the authorization-code
 *    flow PKCE already binds the code to the client that requested it, which
 *    is the attack `nonce` addresses; carrying one would mean a column on
 *    `auth_codes` and a migration for no security this flow lacks. It is not
 *    advertised, so a conformant client will not send one and then wait for an
 *    echo that never comes.
 *  - **`token_endpoint_auth_methods_supported: ["none"]`.** Accurate: these
 *    are public clients. `/api/token` authenticates the *request* — the code
 *    is bound to `(client_id, redirect_uri, code_challenge)` and burned on
 *    first use — rather than the caller holding a shared secret. The stored
 *    `link_secret` is not a client secret and is not used here.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  // The issuer string is `APP_ORIGIN` verbatim, trailing slashes stripped —
  // byte-identical to what `signAssertion` puts in `iss`, because a verifier
  // compares those two strings exactly.
  const issuer = env().APP_ORIGIN.replace(/\/+$/, "");

  return NextResponse.json(
    {
      issuer,
      authorization_endpoint: `${issuer}/api/authorize`,
      token_endpoint: `${issuer}/api/token`,
      // Suite sign-out (amendment S3): a product sends the browser here to sign it out of every product,
      // and Admin POSTs a logout token naming the session's `sid` to each product that session reached.
      end_session_endpoint: `${issuer}/api/end-session`,
      backchannel_logout_supported: true,
      backchannel_logout_session_supported: true,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      // S256 only. `plain` is refused by `authorizeParamsSchema`, and an
      // absent method never defaults — advertising only S256 is how a client
      // learns that before it builds a request.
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
        // Amendment S4: when the person last actually signed in here, for a product's step-up (`prompt=login`,
        // `max_age`). Absent on a code minted before Admin recorded it.
        "auth_time",
      ],
      // Not part of the spec's required set, but the two facts a consumer most
      // needs and would otherwise learn from prose: the header `typ` this
      // issuer pins, and that assertions are single-use.
      "x-codefox-assertion-typ": ASSERTION_TYP,
      "x-codefox-assertion-single-use": true,
    },
    {
      headers: {
        // Matches the JWKS cache age. Discovery changes when the estate's
        // topology does, which is a deploy, not a request.
        "cache-control": "public, max-age=300, must-revalidate",
      },
    },
  );
}
