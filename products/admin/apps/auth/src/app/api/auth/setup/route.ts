import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { db } from "@/db/client";
import { setSessionCookie } from "@/lib/session";
import { setIdentityName } from "@/modules/identities/service";
import { createSession } from "@/modules/sessions/service";
import {
  checkSetupProof,
  setupAttemptLimited,
  setupProofCookieName,
  setupProofCookieOptions,
  signInWithSetupLink,
} from "@/modules/signin/setup-link";

/**
 * What "Continue as" on `/welcome/continue` posts. The link is a GET that a mail scanner or a chat preview may
 * fetch, so it decides nothing and this POST is the only place a session is minted.
 * It never sees the token, only the ten-minute proof `GET /welcome` left in an httpOnly cookie. The form's one
 * field is a name: nothing in it can name an address or stand in for the proof. The cookie is `SameSite=Lax`,
 * so another site cannot press the button.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const back = (path: string) => NextResponse.redirect(appUrl(path), 303);

  if (setupAttemptLimited(request)) return back("/welcome/closed");

  // The proof is spent by being read, whatever is decided.
  const jar = await cookies();
  const proof = checkSetupProof(jar.get(setupProofCookieName())?.value);
  jar.set(setupProofCookieName(), "", { ...setupProofCookieOptions(), maxAge: 0 });
  if (proof !== "ok") return back(proof === "expired" ? "/welcome/closed?expired=1" : "/welcome/closed");

  const result = await signInWithSetupLink(db);
  if (!result.ok) {
    if (result.refusal === "setup_link_closed") return back("/welcome/closed");
    // The code only: the detail names the address, which does not belong in the log.
    console.warn(`[signin] setup link refused ${result.refusal}`);
    return back(`/signin?refused=${result.refusal}`);
  }

  // A blank or overlong name leaves the account as it was: the sign-in stands.
  const form = await request.formData().catch(() => null);
  const name = form?.get("name");
  if (typeof name === "string" && name.trim()) {
    await setIdentityName(db, result.identity.id, name, result.identity.id).catch(() => undefined);
  }

  const session = await createSession(db, result.identity.id, {
    ip: firstHopClientIp(request) ?? null,
    userAgent: request.headers.get("user-agent"),
  });
  await setSessionCookie(session);

  return back("/");
}
