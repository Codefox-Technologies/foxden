import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { withoutBasePath } from "@codefox/shared/http/base-path";
import { requestPathOf } from "@codefox/shared/auth/return-path.ts";
import authConfig, { dropSessionCookies, unauthorizedApi } from "@/auth.config";
import { codefoxSessionSignedOut } from "@/lib/codefox-signout";
import { appUrl } from "@/lib/deployment";

// Next 16 renamed the convention to proxy.ts (middleware.ts still builds with a
// warning, and the old name is what the export check now rejects). It runs on
// the Node runtime. Uses the DB-free config. The `authorized` callback decides
// access; it no-ops when Google SSO isn't configured yet.
//
// One check is the proxy's own, after `authorized` lets a session through: a
// Codefox session whose suite session Admin has signed out (its back channel,
// `lib/codefox-signout.ts`). A JWT has no row to delete, so without this the
// session would still decode and the page would draw itself around API calls
// that all answer 401. One primary-key read, only for a session carrying a
// `sid`; a page goes to the sign-in page (keeping where it was headed), an
// API request gets a 401, and both drop the session cookie.
const nextAuth = NextAuth(authConfig);
export const proxy = nextAuth.auth(async (req) => {
  const sid = (req.auth as { codefoxSid?: unknown } | null)?.codefoxSid;
  if (typeof sid !== "string" || !sid) return NextResponse.next();
  const ended = await codefoxSessionSignedOut(sid).catch((err) => {
    // Fail open to the session's other checks (the `jwt` callback asks the same question wherever `auth()` runs).
    console.warn("[suite-signout] could not read the signed-out list:", err instanceof Error ? err.message : String(err));
    return false;
  });
  if (!ended) return NextResponse.next();
  const pathname = withoutBasePath(req.nextUrl.pathname);
  if (pathname === "/api" || pathname.startsWith("/api/")) return dropSessionCookies(req, unauthorizedApi());
  // No `signed_out`: the sign-in page starts the suite's sign-in by itself, as Fennec's and Culpeo's do, so a person
  // who signed in again in Admin comes straight back here and anyone else meets Admin's sign-in.
  const to = appUrl("/signin", req.nextUrl.href);
  const asked = new URL(req.nextUrl.href);
  asked.pathname = pathname;
  to.searchParams.set("callbackUrl", requestPathOf(asked));
  return dropSessionCookies(req, NextResponse.redirect(to));
});

export const config = {
  // Each exclusion below is the segment itself or the segment followed by `/`
  // (`api/auth(?:/|$)`), never a bare prefix: `api/auth-debug` or
  // `api/admin/members-export` stay behind the session. The image rule is kept
  // because the sign-in page's logo and favicon are served from the public
  // folder before anyone has a session; it is anchored to the end of the path.
  // Run on everything except: Auth.js routes, HMAC webhooks, the secret-gated
  // cron endpoint, the bot-service config pull (X-Bot-Secret, machine-to-machine
  // — a session redirect there would hand bot-service an HTML sign-in page and
  // it would start with none of its settings), the bot-connect authz probe (it returns its own 401/403 for
  // nginx auth_request, which can't follow a redirect), the admin mirror, the admin activity read and
  // the admin member invitation and the admin update route (same reason: all four are HMAC-authenticated and
  // must answer JSON; a session redirect there makes the console's suite panel
  // read "unreachable" while Arctic is perfectly healthy — and each is excluded
  // by full path, not by the api/admin prefix, so a future admin route is
  // protected by default), the sign-in page, Next
  // internals, and static image assets. Also excluded: the MCP endpoint
  // (authenticated by the codefox gateway's bearer, and its refusals must be
  // JSON, never a login redirect).
  // The public share link (/s/<token>) and its recording stream
  // (/api/s/<token>/recording) are excluded too: the token IS the entitlement,
  // both routes 404 a dead one themselves, and a sign-in redirect there breaks
  // "anyone with the link can view" for everyone who isn't a member.
  // A booking link (/b/<slug>, its cancel page /b/cancel/<token>) and the
  // routes behind it (/api/b/...) are for people with no account at all: the
  // guest picking a time. Each route answers for itself and is rate limited.
  // The suite graph's read (/api/suite/read) is excluded by full path for the
  // same reason as the MCP endpoint: its caller is Library's server with a
  // reader-bound bearer, and its refusals are JSON.
  // An agent's recording upload (/api/meetings/import/upload/<token>) is
  // excluded by its own prefix: the signed token is its credential, the caller
  // is a script with no session, and its refusals are JSON. The browser's own
  // chunk route (/api/meetings/import/<id>/upload) stays behind the session.
  matcher: [
    "/((?!api/auth(?:/|$)|api/webhooks(?:/|$)|api/cron(?:/|$)|api/health(?:/|$)|api/bot-config(?:/|$)|api/connect/authz(?:/|$)|api/admin/mirror(?:/|$)|api/admin/members(?:/|$)|api/admin/activity(?:/|$)|api/admin/update(?:/|$)|api/mcp(?:/|$)|api/suite/read(?:/|$)|api/meetings/import/upload/|api/s/|s/|api/b/|b/|signin(?:/|$)|_next/static(?:/|$)|_next/image(?:/|$)|.*\\.(?:png|ico|svg|jpg|jpeg|webp)$).*)",
  ],
};
