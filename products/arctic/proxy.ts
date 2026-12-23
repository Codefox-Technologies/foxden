import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { withoutBasePath } from "@codefox/shared/http/base-path";
import { requestPathOf } from "@codefox/shared/auth/return-path.ts";
import authConfig, { dropSessionCookies, unauthorizedApi } from "@/auth.config";
import { codefoxSessionSignedOut } from "@/lib/codefox-signout";
import { appUrl } from "@/lib/deployment";

// Uses the config without a database: `authorized` decides access. One check is this file's own: a Codefox
// session whose suite session Admin has signed out. A JWT has no row to delete, so without it the page would
// draw around calls that all answer 401.
const nextAuth = NextAuth(authConfig);
export const proxy = nextAuth.auth(async (req) => {
  const sid = (req.auth as { codefoxSid?: unknown } | null)?.codefoxSid;
  if (typeof sid !== "string" || !sid) return NextResponse.next();
  const ended = await codefoxSessionSignedOut(sid).catch((err) => {
    // Fails open: the `jwt` callback asks the same question wherever `auth()` runs.
    console.warn("[suite-signout] could not read the signed-out list:", err instanceof Error ? err.message : String(err));
    return false;
  });
  if (!ended) return NextResponse.next();
  const pathname = withoutBasePath(req.nextUrl.pathname);
  if (pathname === "/api" || pathname.startsWith("/api/")) return dropSessionCookies(req, unauthorizedApi());
  // No `signed_out`, so the sign-in page starts the suite's sign-in by itself, and a person signed in again in
  // Admin comes straight back.
  const to = appUrl("/signin", req.nextUrl.href);
  const asked = new URL(req.nextUrl.href);
  asked.pathname = pathname;
  to.searchParams.set("callbackUrl", requestPathOf(asked));
  return dropSessionCookies(req, NextResponse.redirect(to));
});

export const config = {
  // Each exclusion is the whole segment or the segment and `/`, never a bare prefix: `api/auth-debug` stays
  // behind the session. The routes excluded check their own caller and answer for themselves, never with a
  // sign-in redirect:
  // - Auth.js, HMAC webhooks, the cron endpoints and the bot-service's config pull, each with a secret or
  // signature;
  // - the bot-connect check, which nginx auth_request calls and which cannot follow a redirect;
  // - Admin's update address, by full path, so any other admin route is protected by default;
  // - the suite door, the tool endpoint, the suite read and the two booking-link doors, called by other
  // products' servers;
  // - share links (/s/<token>) and booking links (/b/<slug>) with their APIs, for people with no account;
  // - an agent's upload (/api/meetings/import/upload/<token>), where the signed token is the credential. The
  // browser's own chunk route (/api/meetings/import/<id>/upload) stays behind the session;
  // - the passkey origins list (/.well-known/webauthn), which a browser fetches with no session.
  // Images are excluded because the sign-in page shows its logo before anyone has a session; that rule is
  // anchored to the end of the path.
  matcher: [
    "/((?!api/auth(?:/|$)|api/webhooks(?:/|$)|api/cron(?:/|$)|api/health(?:/|$)|api/bot-config(?:/|$)|api/connect/authz(?:/|$)|api/admin/update(?:/|$)|api/suite/tools(?:/|$)|api/suite/call(?:/|$)|api/suite/read(?:/|$)|api/integrations/growth/booking-link(?:/|$)|api/integrations/fennec/booking-links(?:/|$)|api/meetings/import/upload/|api/s/|s/|api/b/|b/|signin(?:/|$)|\\.well-known/webauthn$|_next/static(?:/|$)|_next/image(?:/|$)|.*\\.(?:png|ico|svg|jpg|jpeg|webp)$).*)",
  ],
};
