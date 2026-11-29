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
 * Never a bare `/signin`: with Codefox on, that page goes straight to Admin, whose own session would sign the
 * person straight back in. `signed_out` is the suite's word for "draw the page" (`shouldAutoStartCodefox`).
 */
const SIGNED_OUT = "/signin?signed_out=1";

/** Auth.js's session cookie and its chunks, either spelling. */
const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

/**
 * `POST`: the user menu's Sign out (components/Sidebar.tsx, a plain form). It ends this app's session itself, then
 * sends the browser on. A Codefox session (one carrying Admin's `sid`) goes to Admin's end-session (amendment S3,
 * as the den products' kit signs out), which signs this browser out of every product, Arctic included through its
 * back channel, and comes back to `/signin?signed_out=all`. Without that, Admin's own session signed the person
 * straight back in at the next visit (the live test). Any other session, or any while Admin is not
 * answering (asked fresh), goes the way `GET` always went.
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
 * `GET`: where Auth.js's own `signOut` lands once it has dropped this app's session cookie (and the destination of
 * any link to the old sign-out). Outside a suite it is the old `/signin` redirect, marked `?signed_out=1`.
 *
 * Inside one (`SUITE_SIGNOUT_COOKIE` set, lib/suite.ts) it signs out of the
 * suite, the way AcmeCRM's own sign-out does: it writes the broadcast on
 * the parent domain, so every other app drops its session on its next load,
 * and it ends the OIDC provider's session (OpenID Connect RP-Initiated
 * Logout, `lib/oidc-logout.ts`), without which "Continue with single sign-on"
 * would sign straight back in. The return is this app's bare origin, which is
 * the post-logout redirect URI the client registers; the middleware takes it
 * on to /signin.
 *
 * If the provider cannot be asked (no end_session_endpoint, discovery down),
 * Arctic's own session and the broadcast still end here; the provider's
 * session outlives it, so the failure is logged loudly rather than hidden.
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

/** The cookie names the request carries, read off its header (a route handler's `Request` has no cookie jar). */
function cookieNames(req: Request): string[] {
  return (req.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.split("=")[0]?.trim() ?? "")
    .filter(Boolean);
}
