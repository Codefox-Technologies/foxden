import { cookies } from "next/headers";
import { newAuthorizationRequest } from "@codefox/shared/auth/oidc.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { intentFrom, nextFrom, OAUTH_COOKIE, oauthCookieOptions, packWorkOauthState } from "@/lib/auth/oauth-cookie";
import { env, googleOidcConfig } from "@/lib/config/env";

export const dynamic = "force-dynamic";

/** A GET (reached from a link, mutates nothing server-side); CSRF protection is the state cookie. */
export async function GET(req: Request) {
  const config = googleOidcConfig();
  // Dark under Codefox (`signInDoors`): a hidden button with a live route would still be a way round Admin.
  if (!config || !signInDoors().google) return Response.redirect(new URL("/login?error=not_configured", env().BASE_URL), 303);
  const url = new URL(req.url);
  const intent = intentFrom(url);
  // A re-auth asks Google for a fresh sign-in and for auth_time, which the callback checks.
  const auth = newAuthorizationRequest(config, intent === "reauth" ? { prompt: "login", maxAge: 0 } : { prompt: "select_account" });
  (await cookies()).set(OAUTH_COOKIE, packWorkOauthState({ state: auth.state, nonce: auth.nonce, verifier: "-", provider: "google", intent, next: nextFrom(url) }), oauthCookieOptions());
  return Response.redirect(auth.url, 303);
}
