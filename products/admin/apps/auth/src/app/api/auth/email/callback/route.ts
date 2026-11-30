import { clientIp } from "@codefox/shared/http/client-ip.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { isIdentitySignInNext } from "@/lib/signin-next";
import { NextResponse } from "next/server";
import { emailSignInConfig } from "@/config/env";
import { appUrl } from "@/lib/app-url";
import { db } from "@/db/client";
import { setSessionCookie } from "@/lib/session";
import { createSession } from "@/modules/sessions/service";
import { consumeSignInLink } from "@/modules/signin/email";

/**
 * Redeem an email sign-in link.
 *
 * A GET, because it is what a mail client's link produces — which means the
 * token travels in a URL and the burn has to be unconditional and immediate.
 * `consumeSignInLink` does that first, before deciding anything: a link fetched
 * by a mail-security scanner and then by the human is a single-use credential
 * used twice, and the second use must lose regardless of who it belongs to.
 *
 * A same-origin return path resumes product sign-in. The destination checks
 * its own app grant; an email proof never grants console access.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const back = (path: string) => NextResponse.redirect(appUrl(path));

  if (!emailSignInConfig()) return back("/signin?error=email_not_configured");

  const next = safeReturnPath(url.searchParams.get("next"));
  const result = await consumeSignInLink(db, url.searchParams.get("token") ?? "", isIdentitySignInNext(next));
  if (!result.ok) {
    // Domain and code only. An email that reached a refusal is still somebody's
    // address, and the container log is not where it needs to be.
    console.warn(`[signin] email refused ${result.refusal}: ${result.detail}`);
    // The mailbox was proven, with no level in Admin: the person keeps the session a product's sign-in would give
    // them, and the refusal page names them, opens their own products and offers a sign-out (as `sso-callback.ts`).
    if (result.refusal === "no_console_access" && result.identity) await startSession(request, result.identity.id);
    return back(`/signin?refused=${result.refusal}`);
  }

  await startSession(request, result.identity.id);
  return back(next ?? "/");
}

async function startSession(request: Request, identityId: string): Promise<void> {
  const token = await createSession(db, identityId, {
    ip: clientIp(request, { hop: "first" }) ?? null,
    userAgent: request.headers.get("user-agent"),
  });
  await setSessionCookie(token);
}
