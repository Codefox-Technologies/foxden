import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { clearedReturnCookieOptions, returnCookieOptions, safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { env } from "@/config/env";
import { GOOGLE_OAUTH_COOKIE, googleCookieOptions } from "@/modules/auth/google-cookie";
import { signInDoors } from "@/modules/auth/sign-in-doors";
import { authorizeUrl } from "@/modules/integrations/google/oauth";

export const runtime = "nodejs";

/**
 * Sign-in entry point: bounce to Google.
 *
 * The state subject is a throwaway nonce. It makes the state unguessable,
 * and the same nonce in an httpOnly cookie ties it to this browser: the
 * callback signs in only the browser holding it, as the Entra and Codefox
 * flows do with theirs. Who you are comes from the id_token on the way back,
 * so a forged state cannot name an account to sign in as.
 *
 * Refused while the Google door is dark (`signInDoors`): unconfigured, or this
 * instance signs in through Codefox Admin, which offers Google itself.
 *
 * `?next=` is where the person was headed (a deep link, the MCP OAuth consent
 * page). Only a same-origin relative path is kept (`safeReturnPath`); the
 * login callback reads the cookie and returns there.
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
