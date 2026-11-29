import { NextRequest, NextResponse } from "next/server";
import { statesMatch } from "@codefox/shared/auth/oidc.ts";
import { db } from "@/db/client";
import { allowedEmailDomains, entraConfig, env } from "@/config/env";
import { clientIp } from "@/lib/client-ip";
import { setSessionCookie } from "@/lib/session";
import { ENTRA_OAUTH_COOKIE, clearedEntraCookieOptions } from "@/modules/auth/entra-cookie";
import { signInDoors } from "@/modules/auth/sign-in-doors";
import { entraKnownOnly } from "@/modules/auth/sso";
import { clearedReturnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { evaluateEntraIdentity, exchangeEntraCode, unpackEntraState } from "@codefox/shared/auth/entra.ts";
import { createSession, findOrCreateSsoUser } from "@/modules/auth/service";

export const runtime = "nodejs";

/**
 * Where Microsoft sends the browser back.
 *
 * The order is the security of the flow, and it is the same order the Codefox
 * and Google callbacks use:
 *
 *   1. **Clear the one-time cookie first, on every path** — a nonce or verifier
 *      that survives its callback can be replayed into a second one.
 *   2. **Check `state` before touching the code** — the code is attacker-
 *      supplied; the state proves this callback belongs to a flow this browser
 *      started, which is what stops a login-CSRF.
 *   3. **Exchange**, which also checks `aud`, `exp` and the `nonce`.
 *   4. **Decide admission** — `evaluateEntraIdentity` against the tenant
 *      allowlist. This is the step the Codefox branch does not have, because
 *      admin already made that decision; here we are the relying party and
 *      Microsoft will issue a token for any work tenant that asks.
 *   5. **Provision and mint our OWN session.**
 *
 * Every refusal lands on `/login` with one of the coarse codes the login page
 * already renders. The `detail` goes to the log and never to the page: a
 * stranger probing this endpoint should not learn which tenants exist.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const params = req.nextUrl.searchParams;

  // Step 1.
  const stored = unpackEntraState(req.cookies.get(ENTRA_OAUTH_COOKIE)?.value);
  const secure = env().NODE_ENV === "production";
  const back = (path: string) => {
    const res = NextResponse.redirect(`${env().APP_ORIGIN}${path}`);
    res.cookies.set(ENTRA_OAUTH_COOKIE, "", clearedEntraCookieOptions());
    return res;
  };

  // Shut whenever the start route is (`signInDoors`). The state cookie is
  // plain JSON a person can write themselves, so without this a Microsoft
  // sign-in completed by hand would get in behind the hidden button — past
  // the grant Codefox Admin checks.
  const config = entraConfig();
  if (!config || !signInDoors().entra) return back("/login?error=sso_unavailable");

  // Microsoft reports a refusal as `?error=` on the redirect. `access_denied`
  // is the person cancelling at the consent screen, which is not a failure
  // worth an alarming message.
  const authorizeError = params.get("error");
  if (authorizeError) {
    console.warn(`[entra-sso] authorize refused: ${authorizeError}`);
    return back(authorizeError === "access_denied" ? "/login" : "/login?error=failed");
  }

  // Step 2.
  if (!stored || !statesMatch(stored.state, params.get("state"))) {
    return back("/login?error=failed");
  }
  const code = params.get("code");
  if (!code) return back("/login?error=failed");

  try {
    // Step 3.
    const exchanged = await exchangeEntraCode(config, code, {
      verifier: stored.verifier,
      nonce: stored.nonce,
    });
    if (!exchanged.ok) {
      console.warn(`[entra-sso] exchange failed (${exchanged.failure}): ${exchanged.detail}`);
      return back("/login?error=failed");
    }

    // Step 4.
    const decision = evaluateEntraIdentity(exchanged.claims, config.allowedTenants);
    if (!decision.ok) {
      console.warn(`[entra-sso] refused (${decision.reason}): ${decision.detail}`);
      return back(`/login?error=${decision.reason}`);
    }

    // Step 5. A tenant that is not on the allowlist (a blank list accepts any
    // work or school tenant) is admitted by the same domain rule as Google's
    // sign-in, and otherwise reaches only an existing account or invitation.
    const knownOnly = entraKnownOnly(decision, allowedEmailDomains());
    const user = await db.transaction((tx) =>
      findOrCreateSsoUser(tx, { email: decision.email, name: decision.name }, "entra_sso", knownOnly),
    );
    if (!user && knownOnly) {
      // No account or invitation let the address in (or its account is switched
      // off): the domain's refusal stands, as on the Google path.
      console.warn(`[entra-sso] refused domain_not_allowed for @${decision.email.split("@")[1] ?? "?"}`);
      return back("/login?error=domain_not_allowed");
    }
    if (!user) {
      // The account exists but is disabled — told apart from a refusal so the
      // person hears "ask to be re-enabled" rather than "you are not allowed".
      return back("/login?error=account_disabled");
    }

    const token = await createSession(db, user.id, {
      ip: clientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
    });
    await setSessionCookie(token);

    // Return to where the start route was told the person was headed — a deep
    // link or the MCP OAuth consent page. Re-validated: it came from a cookie.
    const ret = req.cookies.get("oauth_return")?.value;
    const res = back(safeReturnPath(ret) ?? "/");
    if (ret) res.cookies.set("oauth_return", "", clearedReturnCookieOptions(secure));
    return res;
  } catch (err) {
    console.error("[entra-sso] callback failed:", err);
    return back("/login?error=failed");
  }
}
