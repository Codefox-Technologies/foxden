import { NextRequest, NextResponse } from "next/server";
import { completeCodefoxSignIn, type CodefoxRefusal } from "@codefox/shared/auth/codefox-callback.ts";
import { unpackCodefoxState } from "@codefox/shared/auth/codefox-client.ts";
import { clearedReturnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { db } from "@/db/client";
import { env } from "@/config/env";
import { admitsVisitor } from "@/config/playground";
import { clientIp } from "@/lib/client-ip";
import { refreshAccessNow } from "@/modules/access/feed";
import { foldSignInRole, syncRolesFromAdmin } from "@/modules/access/people-from-admin";
import { setSessionCookie } from "@/lib/session";
import { clearedCodefoxCookieOptions, CODEFOX_OAUTH_COOKIE, codefoxAuthClient } from "@/modules/auth/codefox";
import { createSession, findOrCreateSsoUser } from "@/modules/auth/service";

export const runtime = "nodejs";

const LOGIN_ERROR: Record<CodefoxRefusal, string> = {
  not_configured: "sso_unavailable",
  refused: "no_grant",
  failed: "failed",
  account_disabled: "account_disabled",
};

/**
 * `completeCodefoxSignIn` does the relying-party leg. Here: clear the one-time cookie on every path, mint
 * Fennec's own session, and go to the return path. No domain check: Admin already refused anyone without a
 * live `fennec` grant.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const secure = env().NODE_ENV === "production";
  const back = (path: string) => {
    const res = NextResponse.redirect(`${env().APP_ORIGIN}${path}`);
    res.cookies.set(CODEFOX_OAUTH_COOKIE, "", clearedCodefoxCookieOptions());
    return res;
  };

  try {
    const result = await completeCodefoxSignIn({
      params: req.nextUrl.searchParams,
      stored: unpackCodefoxState(req.cookies.get(CODEFOX_OAUTH_COOKIE)?.value),
      client: codefoxAuthClient(),
      // While Admin manages people, the role it granted becomes the row's, new or not.
      provision: async (claims) => {
        // A playground install belongs to one visitor: anybody else's assertion is refused before any row is made.
        const e = env();
        if (e.PLAYGROUND_MODE === "on" && !admitsVisitor({ org: e.PLAYGROUND_VISITOR_ORG ?? "", email: e.PLAYGROUND_VISITOR_EMAIL ?? "" }, claims)) {
          return { refuse: "refused" as const };
        }
        return db.transaction(async (tx) => {
          const user = await findOrCreateSsoUser(tx, { email: claims.email, name: claims.name }, "codefox_sso");
          if (user) await foldSignInRole(tx, user.id, claims.app_role);
          return user;
        });
      },
      // Fold in the grant Admin re-emits at link time, or `enforce` refuses a first sign-in until the next poll.
      refreshAccess: refreshAccessNow,
      syncPeople: () => syncRolesFromAdmin(db),
    });
    if (!result.ok) return back(`/login?error=${LOGIN_ERROR[result.reason]}`);

    const token = await createSession(db, result.user.id, {
      ip: clientIp(req.headers),
      userAgent: req.headers.get("user-agent"),
      // The suite session this sign-in belongs to, so Admin's back-channel sign-out can end it.
      codefoxSid: result.claims.sid ?? null,
    });
    await setSessionCookie(token);

    // Validated again because it came back from a cookie the browser held.
    const ret = req.cookies.get("oauth_return")?.value;
    const res = back(safeReturnPath(ret) ?? "/");
    if (ret) res.cookies.set("oauth_return", "", clearedReturnCookieOptions(secure));
    return res;
  } catch (err) {
    console.error("[codefox-sso] callback failed:", err);
    return back("/login?error=failed");
  }
}
