import Google from "next-auth/providers/google";
import Auth0 from "next-auth/providers/auth0";
import type { NextAuthConfig } from "next-auth";
import type { OIDCConfig } from "next-auth/providers";
import { NextResponse, type NextRequest } from "next/server";
import { requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { BASE_PATH, withBasePath, withoutBasePath } from "@codefox/shared/http/base-path";
import { appUrl, deploymentMode, legacyAuth0Configured, signInConfigured } from "./lib/deployment";
import {
  EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS,
  externalDirectory,
  sessionPastExternalDirectoryLimit,
} from "./lib/directory";
import { signInProviders } from "./lib/signin-providers";
import { suiteSignedOut, suiteSignoutCookie } from "./lib/suite";

/** The edge-safe half of the Auth.js config, used by `proxy.ts`: no database imports. `auth.ts` adds the rest. */
// Exactly the providers the sign-in screen draws. With only Codefox Auth or Microsoft set this registers none,
// which Auth.js accepts: those two are legs of their own under `/api/auth/`, so their account checks always
// run. The password provider needs the database, so `auth.ts` adds it.
const drawn = signInProviders();

/**
 * Any standard OpenID Connect provider. Auth.js checks the discovery document's `issuer` against
 * AUTH_OIDC_ISSUER, so it is written exactly as the provider publishes it.
 */
export function oidcProvider(env: Record<string, string | undefined> = process.env): OIDCConfig<Record<string, unknown>> {
  return {
    id: "oidc",
    name: "Single sign-on",
    type: "oidc",
    issuer: env.AUTH_OIDC_ISSUER?.trim(),
    clientId: env.AUTH_OIDC_ID?.trim(),
    clientSecret: env.AUTH_OIDC_SECRET?.trim(),
    checks: ["pkce", "state", "nonce"],
    authorization: { params: { scope: "openid profile email" } },
  };
}

/**
 * Under a base path next-auth would take `AUTH_URL`'s pathname, or /api/auth, as its base path, and both miss
 * our routes. `pages.signIn` is sent to browsers as is, so it carries the prefix too.
 */
export const basePathAuthConfig = BASE_PATH
  ? { basePath: `${BASE_PATH}/api/auth`, pages: { signIn: withBasePath("/signin") } }
  : {};

/**
 * Built here rather than left to next-auth's redirect. An API request gets a 401, never a redirect: a fetch
 * that follows one reaches `/api/auth/codefox/start` and replaces the state cookie of a sign-in in progress. A
 * page gets `callbackUrl` as a same-origin path: next-auth writes an absolute URL, which the path check
 * refuses.
 */
function signInOrDeny(request: NextRequest): NextResponse {
  const pathname = withoutBasePath(request.nextUrl.pathname);
  if (pathname === "/api" || pathname.startsWith("/api/")) return unauthorizedApi();
  // On the public origin (`appUrl`), not `request.nextUrl`'s: behind the box's proxy that is the container's own address.
  const to = appUrl("/signin", request.nextUrl.href);
  const asked = new URL(request.nextUrl.href);
  asked.pathname = pathname;
  to.searchParams.set("callbackUrl", requestPathOf(asked));
  return NextResponse.redirect(to);
}

/**
 * Cleared with `Secure` on a `__Secure-` name: a browser ignores a `__Secure-` cookie set without it, and the
 * ended session would sign the person straight back in.
 */
export function dropSessionCookies(req: { cookies: { getAll(): { name: string }[] } }, out: NextResponse): NextResponse {
  for (const { name } of req.cookies.getAll()) {
    if (!/^(__Secure-)?authjs\.session-token(\.\d+)?$/.test(name)) continue;
    out.cookies.set(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: name.startsWith("__Secure-") });
  }
  return out;
}

/**
 * `x-session: none` sends the page to sign-in (`lib/session-watch.ts`); no other 401 (a share password, a
 * scoped key) may carry it.
 */
export function unauthorizedApi(): NextResponse {
  return NextResponse.json(
    { error: "unauthorized" },
    { status: 401, headers: { "cache-control": "no-store", "x-session": "none" } },
  );
}

const configured = [...(drawn.google ? [Google] : []), ...(drawn.oidc ? [legacyAuth0Configured() ? Auth0 : oidcProvider()] : [])];

export default {
  providers: configured,
  pages: { signIn: "/signin" },
  ...basePathAuthConfig,
  // The proxy re-issues the session cookie; under an external directory it must not stamp a 30-day expiry on it
  // (auth.ts sets the same maxAge).
  ...(externalDirectory() ? { session: { strategy: "jwt" as const, maxAge: EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS } } : {}),
  trustHost: true,
  // @auth/core needs a secret even when sign-in is off, so there it gets a throwaway. The test is
  // `signInConfigured()`, not one provider's key, or an OIDC-only install would sign its sessions with a secret
  // published in this file.
  secret: process.env.AUTH_SECRET ?? (signInConfigured() ? undefined : "recall-dev-dormant-secret"),
  callbacks: {
    authorized({ auth, request }) {
      // Next's base path is lost when next-auth rebuilds the request for AUTH_URL, so it is taken off here.
      const pathname = withoutBasePath(request.nextUrl.pathname);
      // With no sign-in configured a self-hosted box is open, because its installer puts nginx Basic-Auth in front.
      // A managed box has none, so there a missing sign-in config fails closed: open would publish every recording
      // (lib/deployment.ts).
      if (!signInConfigured()) return deploymentMode() === "selfhost" || signInOrDeny(request);
      // Webhooks authenticate by HMAC, not by a session.
      if (pathname.startsWith("/api/webhooks")) return true;
      // The suite signed out after this session signed in: drop the cookie here, or /signin would find it and the
      // next request would land back in the same session.
      const cookie = suiteSignoutCookie();
      const suiteEnded = Boolean(auth && cookie && suiteSignedOut(request.cookies.get(cookie)?.value, auth.authedAt));
      // A day from sign-in, not from the last request, so a grant revoked at the identity provider reaches a busy
      // tab within that day.
      const dayIsUp = Boolean(auth && externalDirectory() && sessionPastExternalDirectoryLimit(auth.authedAt));
      if (auth && (suiteEnded || dayIsUp)) {
        const api = pathname === "/api" || pathname.startsWith("/api/");
        const out = api ? unauthorizedApi() : NextResponse.redirect(appUrl("/signin", request.nextUrl.href));
        return dropSessionCookies(request, out);
      }
      return Boolean(auth) || signInOrDeny(request);
    },
    // Carries the sign-in time to `authorized` above.
    session({ session, token }) {
      if (typeof token.authedAt === "number") session.authedAt = token.authedAt;
      // For the proxy's suite sign-out check only: `/api/auth/session` is answered by `auth.ts`, whose own callback
      // replaces this one.
      if (typeof token.codefoxSid === "string") (session as { codefoxSid?: string }).codefoxSid = token.codefoxSid;
      return session;
    },
  },
} satisfies NextAuthConfig;
