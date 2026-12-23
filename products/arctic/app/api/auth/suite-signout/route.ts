import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { codefoxAdminAnswering, codefoxEndSessionUrl } from "@codefox/shared/auth/codefox-client.ts";
import { isSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { config } from "@/lib/app-config";
import { codefoxAuthConfig, secureCookies, sessionCookieName } from "@/lib/codefox-sso";
import { appBaseOr, appUrl, legacyAuth0Configured } from "@/lib/deployment";
import { endSessionUrl } from "@/lib/oidc-logout";
import { signInProviders } from "@/lib/signin-providers";
import { parentCookieDomain, suiteSignoutCookie } from "@/lib/suite";

export const dynamic = "force-dynamic";

/**
 * Never a bare `/signin`: with Codefox on, that page goes to Admin, whose session would sign the person
 * straight back in.
 */
const SIGNED_OUT = "/signin?signed_out=1";

const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

/**
 * Ends this app's session, then a Codefox session goes to Admin's end-session: without that, Admin would sign
 * the person straight back in. Any other session, or any while Admin is not answering, goes the way `GET`
 * goes.
 */
export async function POST(req: Request) {
  const base = appBaseOr(req.url);
  if (!isSameOrigin({ origin: req.headers.get("origin"), secFetchSite: req.headers.get("sec-fetch-site") }, base, "allow")) {
    return new NextResponse("Cross-origin form refused", { status: 403 });
  }
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  const token = secret
    ? await getToken({ req, secret, secureCookie: secureCookies(), cookieName: sessionCookieName() }).catch(() => null)
    : null;
  const sid = typeof token?.codefoxSid === "string" && token.codefoxSid ? token.codefoxSid : null;
  const codefox = codefoxAuthConfig();

  let res: NextResponse;
  if (sid && codefox && (await codefoxAdminAnswering(codefox.issuer, { fresh: true }))) {
    const returnTo = appUrl("/signin", req.url);
    returnTo.searchParams.set("signed_out", "all");
    res = NextResponse.redirect(codefoxEndSessionUrl(codefox, { returnTo: returnTo.href, hint: sid }), 303);
  } else {
    res = await signOutElsewhere(req, 303);
  }
  // Cleared with the attributes it was set with: a browser ignores a `__Secure-` cookie set without `Secure`.
  for (const name of cookieNames(req)) {
    if (!SESSION_COOKIE.test(name)) continue;
    res.cookies.set(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: name.startsWith("__Secure-") || secureCookies() });
  }
  return res;
}

/**
 * Where Auth.js's own `signOut` lands. Inside a suite it also signs out of the suite and ends the OIDC
 * provider's session, or single sign-on would sign straight back in. The return is this app's bare origin, the
 * post-logout redirect URI the client registers. If the provider cannot be asked its session outlives this
 * one, so the failure is logged loudly.
 */
export async function GET(req: Request) {
  return signOutElsewhere(req, 307);
}

async function signOutElsewhere(req: Request, status: 303 | 307): Promise<NextResponse> {
  const base = appBaseOr(req.url);
  const cookie = suiteSignoutCookie();
  if (!cookie) return NextResponse.redirect(appUrl(SIGNED_OUT, req.url), status);

  let target = appUrl(SIGNED_OUT, req.url).toString();
  const legacy = legacyAuth0Configured();
  const issuer = (legacy ? process.env.AUTH_AUTH0_ISSUER : config("AUTH_OIDC_ISSUER"))?.trim();
  const clientId = (legacy ? process.env.AUTH_AUTH0_ID : config("AUTH_OIDC_ID"))?.trim();
  if (signInProviders().oidc && issuer && clientId) {
    const ended = await endSessionUrl({ issuer, clientId, postLogoutRedirectUri: base });
    if (ended.ok) target = ended.url;
    else console.error(`[suite-signout] the OIDC provider's session was not ended: ${ended.reason}`);
  }

  const res = NextResponse.redirect(target, status);
  const domain = parentCookieDomain(new URL(base).host);
  res.cookies.set(cookie, String(Date.now()), {
    ...(domain ? { domain } : {}),
    path: "/",
    maxAge: 24 * 60 * 60,
    secure: base.startsWith("https:"),
    sameSite: "lax",
  });
  return res;
}

function cookieNames(req: Request): string[] {
  return (req.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.split("=")[0]?.trim() ?? "")
    .filter(Boolean);
}
