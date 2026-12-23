import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { env } from "@/config/env";
import { GOOGLE_OAUTH_COOKIE, googleCookieOptions } from "@/modules/auth/google-cookie";
import { signInDoors } from "@/modules/auth/sign-in-doors";
import { authorizeUrl } from "@/modules/integrations/google/oauth";

export const runtime = "nodejs";

/**
 * The state subject is a throwaway nonce, and the same nonce in an httpOnly cookie ties it to this
 * browser. Who you are comes from the id_token, so a forged state cannot name an account. Refused while
 * the Google door is dark (`signInDoors`). Only a same-origin relative `?next=` is kept
 * (`safeReturnPath`).
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!signInDoors().google) {
    return NextResponse.redirect(`${env().APP_ORIGIN}/login?error=sso_unavailable`);
  }
  const nonce = randomBytes(16).toString("hex");
  const res = NextResponse.redirect(authorizeUrl({ flow: "login", subject: nonce }));
  res.cookies.set(GOOGLE_OAUTH_COOKIE, nonce, googleCookieOptions());
  const next = safeReturnPath(req.nextUrl.searchParams.get("next"));
  const secure = env().NODE_ENV === "production";
  if (next) res.cookies.set("oauth_return", next, returnCookieOptions(secure));
  else res.cookies.set("oauth_return", "", clearedReturnCookieOptions(secure));
  return res;
}
