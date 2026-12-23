import { clientIp } from "@codefox/shared/http/client-ip.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { isIdentitySignInNext } from "@/lib/signin-next";
import { NextResponse } from "next/server";
import { emailSignInConfig } from "@/config/env";
import { appUrl } from "@/lib/app-url";
import { consoleTurnsAway } from "@/lib/asked-for";
import { db } from "@/db/client";
import { setSessionCookie } from "@/lib/session";
import { createSession } from "@/modules/sessions/service";
import { consumeSignInLink } from "@/modules/signin/email";
import { getAsked, setAsked } from "@/lib/asked-cookie";
import { afterSignIn } from "@/modules/signin/asked";

/**
 * Redeems an email sign-in link. A mail client's link is a GET, so the token travels in a URL and
 * `consumeSignInLink` burns it first, before deciding anything: the second use must lose, whoever it is.
 * The destination checks its own app grant; an email proof never grants console access.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const back = (path: string) => NextResponse.redirect(appUrl(path));

  if (!emailSignInConfig()) return back("/signin?error=email_not_configured");

  const next = safeReturnPath(url.searchParams.get("next"));
  const result = await consumeSignInLink(db, url.searchParams.get("token") ?? "", isIdentitySignInNext(next));
  if (!result.ok) {
    // Domain and code only: the address does not belong in the log.
    console.warn(`[signin] email refused ${result.refusal}: ${result.detail}`);
    // The mailbox was proven, with no level in Admin: the person keeps the session a product's sign-in would give
    // them, and the refusal page offers their products and a sign-out (as `sso-callback.ts`).
    if (result.refusal === "no_console_access" && result.identity) {
      await startSession(request, result.identity.id);
      return back(consoleTurnsAway(next, true));
    }
    return back(`/signin?refused=${result.refusal}`);
  }

  await startSession(request, result.identity.id);
  // The link was used, so it no longer counts toward the three this browser may have alive for the address.
  await setAsked(afterSignIn(await getAsked()));
  return back(next ?? "/");
}

async function startSession(request: Request, identityId: string): Promise<void> {
  const token = await createSession(db, identityId, {
    ip: clientIp(request, { hop: "first" }) ?? null,
    userAgent: request.headers.get("user-agent"),
  });
  await setSessionCookie(token);
}
