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

/**
 * Edge-safe Auth.js config — providers + the route-gating `authorized` callback,
 * with NO database imports. Used by `middleware.ts` (Edge runtime). The full
 * config in `auth.ts` spreads this and adds the DB-backed callbacks.
 */
// Exactly the providers the sign-in screen draws: `signInProviders` is the
// one answer for both, including its zero-config fallback (no SSO at all
// still registers Google so Auth.js has a provider and the dormant path is
// unchanged) and the Codefox Auth precedence rule (issuer set means Google and
// the OIDC door are neither drawn nor registered, so there is no
// `/api/auth/signin/google` to walk in through; see `signInPolicy`). A box
// signing in through Codefox Auth alone therefore registers NO provider,
// which Auth.js accepts: `authorized` below still gates every route, and the
// leg under `/api/auth/codefox/` mints the session itself.
//
// Microsoft is not an Auth.js provider either: like Codefox it is a leg of its
// own under `/api/auth/microsoft/` (`lib/microsoft-sso.ts`), so the suite's
// account checks (tenant issuer, no guests, `xms_edov`) run on every token.
//
// The password door's Credentials provider is NOT registered here: its
// `authorize` needs the database, and this file must stay Edge-safe. `auth.ts`
// appends it when `drawn.password` is set; middleware never needs it.
const drawn = signInProviders();

/**
 * The single sign-on door: any standards-compliant OpenID Connect provider
 * (Acme meet signs in through Acme Identity at https://id.acme.ai). Endpoints
 * come from `<AUTH_OIDC_ISSUER>/.well-known/openid-configuration`, and Auth.js
 * checks that the document's `issuer` matches this value, so it is written
 * exactly as the provider publishes it. The callback a client registers is
 * `<APP_URL>/api/auth/callback/oidc`. PKCE, state and nonce are all checked:
 * the provider is a confidential client, but the code still travels through
 * the browser.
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
 * Served under a base path (NEXT_PUBLIC_BASE_PATH, the playground's /meet), Auth.js
 * needs to be told where its routes are: `${BASE_PATH}/api/auth`. Left to itself,
 * next-auth takes `AUTH_URL`'s pathname as its base path (an AUTH_URL of
 * https://h/meet would make it /meet, where no route of its lives) or falls back to
 * /api/auth, which misses the prefix the request URL carries. `pages.signIn` is a
 * path @auth/core sends browsers to as is, so it carries the prefix too. Empty, and
 * so absent from both configs, without a base path. `auth.ts` hands the same to
 * the shared implementation.
 */
export const basePathAuthConfig = BASE_PATH
  ? { basePath: `${BASE_PATH}/api/auth`, pages: { signIn: withBasePath("/signin") } }
  : {};

/**
 * What an unauthenticated request gets, built here rather than left to
 * next-auth's own redirect:
 *
 * - An API request gets a 401 in JSON, never a redirect. A fetch that follows
 *   a redirect to /signin reaches `/api/auth/codefox/start` and on to Admin,
 *   which CORS stops, and on the way it mints a state cookie over the one a
 *   sign-in in progress is carrying (the live test: the page's
 *   polling broke the visitor's own sign-in).
 * - A page goes to /signin with `callbackUrl` as a same-origin path (no
 *   `_rsc`), which `signInReturnPath` keeps. next-auth writes it as an absolute
 *   URL, which the path check refused, so every deep link landed on `/`. Under
 *   a base path next-auth also got `pages.signIn` wrong (it either doubled the
 *   prefix or lost it), which is why this was first written for that case.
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
 * `out` with Auth.js's session cookie and its chunks cleared. Cleared with `Secure` on a `__Secure-` name: a browser
 * ignores a `__Secure-` cookie set without it, so a bare delete left the session in place and the ended session
 * signed the person straight back in to the page that had just refused it.
 */
export function dropSessionCookies(req: { cookies: { getAll(): { name: string }[] } }, out: NextResponse): NextResponse {
  for (const { name } of req.cookies.getAll()) {
    if (!/^(__Secure-)?authjs\.session-token(\.\d+)?$/.test(name)) continue;
    out.cookies.set(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: name.startsWith("__Secure-") });
  }
  return out;
}

/**
 * The 401 an API route answers itself for a request with no session. `x-session: none` tells the page's fetch watch
 * (`lib/session-watch.ts`) to go to the sign-in page, and no other 401 (a share password, a scoped key) carries it.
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
  // The middleware re-issues the session cookie; under an external directory
  // it must not stamp a 30-day expiry on it (auth.ts sets the same maxAge).
  ...(externalDirectory() ? { session: { strategy: "jwt" as const, maxAge: EXTERNAL_DIRECTORY_SESSION_MAX_AGE_SECONDS } } : {}),
  trustHost: true,
  // @auth/core asserts a secret before the `authorized` callback runs, so even
  // dormant middleware needs one. When SSO is off (demo / zero-config mode) fall
  // back to a throwaway so `pnpm dev` doesn't spew MissingSecret; the moment ANY
  // SSO provider is turned on a real AUTH_SECRET becomes mandatory again —
  // `signInConfigured()`, not AUTH_GOOGLE_ID alone, or an OIDC-only install
  // would quietly sign its sessions with a secret published in this file.
  // (The password door is never on without a real secret: passwordConfigured.)
  secret: process.env.AUTH_SECRET ?? (signInConfigured() ? undefined : "recall-dev-dormant-secret"),
  callbacks: {
    authorized({ auth, request }) {
      // Without the base path: next-auth rebuilds the request when AUTH_URL is set,
      // and the rebuilt URL no longer knows Next's base path. Identity without one.
      const pathname = withoutBasePath(request.nextUrl.pathname);
      // Until SSO is configured, run in single-tenant mode — the self-host
      // installer seeds an nginx Basic-Auth htpasswd, so the app is still gated
      // by something. Don't lock those deployments out.
      //
      // But that htpasswd is the *installer's* doing, not this app's, and a
      // managed box has none: meet.codefox.ai carries exactly one `auth_basic`
      // directive and it is `off`. There, a missing SSO config would publish
      // every meeting recording to the internet. `deploymentMode()` tells the
      // two apart — a managed deployment that has lost its SSO config is broken,
      // not open: fail closed. See lib/deployment.ts for why that is now its own
      // signal and no longer CODEFOX_AUTH_ORIGIN's third job.
      //
      // Built-in password sign-in counts as configured: once it is on (by
      // default on a box with no SSO, a database and an AUTH_SECRET), every
      // request needs a session, and Basic-Auth can be switched off.
      if (!signInConfigured()) return deploymentMode() === "selfhost" || signInOrDeny(request);
      // Machine-to-machine webhooks authenticate via HMAC, not a session.
      if (pathname.startsWith("/api/webhooks")) return true;
      // The suite signed out after this session signed in (lib/suite.ts):
      // drop the session cookie here, or /signin would find it and the next
      // request would land back in the same session.
      const cookie = suiteSignoutCookie();
      const suiteEnded = Boolean(auth && cookie && suiteSignedOut(request.cookies.get(cookie)?.value, auth.authedAt));
      // Under an external directory a session lasts a day from sign-in, not a
      // day from the last request (lib/directory.ts), so a grant revoked at
      // the identity provider reaches an open, busy tab within that day.
      const dayIsUp = Boolean(auth && externalDirectory() && sessionPastExternalDirectoryLimit(auth.authedAt));
      if (auth && (suiteEnded || dayIsUp)) {
        const api = pathname === "/api" || pathname.startsWith("/api/");
        const out = api ? unauthorizedApi() : NextResponse.redirect(appUrl("/signin", request.nextUrl.href));
        return dropSessionCookies(request, out);
      }
      return Boolean(auth) || signInOrDeny(request);
    },
    // Carries the sign-in time (`auth.ts` stamps it) to `authorized` above;
    // the full config's own `session` callback replaces this one.
    session({ session, token }) {
      if (typeof token.authedAt === "number") session.authedAt = token.authedAt;
      // The suite session a Codefox sign-in belongs to, for the proxy's suite sign-out check (proxy.ts). This
      // callback serves the proxy only: `/api/auth/session` is answered by `auth.ts`, whose own callback replaces it.
      if (typeof token.codefoxSid === "string") (session as { codefoxSid?: string }).codefoxSid = token.codefoxSid;
      return session;
    },
  },
} satisfies NextAuthConfig;
