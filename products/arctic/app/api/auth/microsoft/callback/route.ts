import { NextRequest, NextResponse } from "next/server";
import { unpackEntraState } from "@codefox/shared/auth/entra.ts";
import { clearedCodefoxCookieOptions } from "@/lib/codefox-sso";
import { appUrl } from "@/lib/deployment";
import {
  completeMicrosoftCallback,
  MICROSOFT_OAUTH_COOKIE,
  MICROSOFT_RETURN_COOKIE,
  microsoftCallbackDeps,
} from "@/lib/microsoft-sso";

export const runtime = "nodejs";

/**
 * Where Microsoft sends the browser back. The checks and their order live in
 * `completeMicrosoftCallback`; this route reads the two cookies, clears them on
 * every path (a verifier that survives its callback can be replayed), and sets
 * the Auth.js session cookie on success.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const stored = unpackEntraState(req.cookies.get(MICROSOFT_OAUTH_COOKIE)?.value);
  const returnTo = req.cookies.get(MICROSOFT_RETURN_COOKIE)?.value;

  const redirect = (path: string) => {
    const res = NextResponse.redirect(appUrl(path, req.url));
    res.cookies.set(MICROSOFT_OAUTH_COOKIE, "", clearedCodefoxCookieOptions());
    res.cookies.set(MICROSOFT_RETURN_COOKIE, "", clearedCodefoxCookieOptions());
    return res;
  };

  try {
    const result = await completeMicrosoftCallback(
      { params: req.nextUrl.searchParams, stored, returnTo },
      microsoftCallbackDeps(),
    );
    if (!result.ok) return redirect(`/signin?error=${result.error}`);
    const res = redirect(result.redirectTo);
    res.cookies.set(result.session.name, result.session.value, result.session.options);
    return res;
  } catch (err) {
    console.error("[microsoft-sso] callback failed:", err);
    return redirect("/signin?error=MicrosoftAuth");
  }
}
