import { NextRequest, NextResponse } from "next/server";
import { unpackCodefoxState } from "@codefox/shared/auth/codefox-client";
import {
  clearedCodefoxCookieOptions,
  CODEFOX_OAUTH_COOKIE,
  CODEFOX_RETURN_COOKIE,
  codefoxCallbackDeps,
  completeCodefoxCallback,
} from "@/lib/codefox-sso";
import { appUrl } from "@/lib/deployment";

export const runtime = "nodejs";

/**
 * Where Codefox Auth sends the browser back after authenticating the person.
 * The checks and their order live in `completeCodefoxCallback`; this route
 * owns only what needs a request: reading the two cookies, clearing them on
 * every path (a verifier that survives its callback can be replayed into a
 * second one), and setting the Auth.js session cookie on success.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const stored = unpackCodefoxState(req.cookies.get(CODEFOX_OAUTH_COOKIE)?.value);
  const returnTo = req.cookies.get(CODEFOX_RETURN_COOKIE)?.value;

  const redirect = (path: string) => {
    const res = NextResponse.redirect(appUrl(path, req.url));
    res.cookies.set(CODEFOX_OAUTH_COOKIE, "", clearedCodefoxCookieOptions());
    res.cookies.set(CODEFOX_RETURN_COOKIE, "", clearedCodefoxCookieOptions());
    return res;
  };

  try {
    const result = await completeCodefoxCallback(
      { params: req.nextUrl.searchParams, stored, returnTo },
      codefoxCallbackDeps(),
    );
    if (!result.ok) return redirect(`/signin?error=${result.error}`);
    const res = redirect(result.redirectTo);
    res.cookies.set(result.session.name, result.session.value, result.session.options);
    return res;
  } catch (err) {
    console.error("[codefox-sso] callback failed:", err);
    return redirect("/signin?error=CodefoxAuth");
  }
}
