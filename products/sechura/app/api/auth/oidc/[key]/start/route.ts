import { cookies } from "next/headers";
import { providerDoorOpen } from "@/lib/auth/codefox";
import { loadIdentityProvider } from "@/lib/auth/identity-providers";
import { intentFrom, nextFrom, OAUTH_COOKIE, oauthCookieOptions, packWorkOauthState } from "@/lib/auth/oauth-cookie";
import { authorizeUrl, oidcRedirectUri, randomSecret } from "@/lib/auth/oidc-provider";
import { env } from "@/lib/config/env";
import { withReadSnapshot } from "@/lib/db/tx";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const provider = await withReadSnapshot((tx) => loadIdentityProvider(tx, key));
  if (!provider || !provider.enabled || !providerDoorOpen(provider.kind)) return Response.redirect(new URL("/login?error=not_configured", env().BASE_URL), 303);
  const url = new URL(req.url);
  const intent = intentFrom(url);
  const s = { state: randomSecret(), nonce: randomSecret(), verifier: randomSecret(), provider: `oidc:${key}`, intent, next: nextFrom(url) };
  (await cookies()).set(OAUTH_COOKIE, packWorkOauthState(s), oauthCookieOptions());
  return Response.redirect(authorizeUrl(provider, { redirectUri: oidcRedirectUri(key), ...s, reauth: intent === "reauth" }), 303);
}
