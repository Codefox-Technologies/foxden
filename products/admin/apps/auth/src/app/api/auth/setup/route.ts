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
 * The setup link's sign-in: what the "Continue as" button on
 * `/welcome/continue` posts.
 *
 * **A POST, and that is the point.** The link itself is a GET that anything
 * may fetch (a mail scanner, a chat preview), so the GET decides nothing and
 * this is the only place a session is minted. It never sees the token: what
 * it reads is the ten-minute proof `GET /welcome` left in an httpOnly cookie.
 * The body's one field is the name the Owner typed: nothing a form carries
 * can name an address or stand in for the proof.
 *
 * Another site cannot press the button for somebody: the proof's cookie is
 * `SameSite=Lax`, which a cross-site form post does not carry.
 *
 * From the proof on it is the email callback's own ending: `signInWithEmail`
 * for the bootstrap address, then the session and the cookie.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const back = (path: string) => NextResponse.redirect(appUrl(path), 303);

  if (setupAttemptLimited(request)) return back("/welcome/closed");

  // The proof is spent by being read, whatever is decided: Continue is pressed once per opening of the link.
  const jar = await cookies();
  const proof = checkSetupProof(jar.get(setupProofCookieName())?.value);
  jar.set(setupProofCookieName(), "", { ...setupProofCookieOptions(), maxAge: 0 });
  if (proof !== "ok") return back(proof === "expired" ? "/welcome/closed?expired=1" : "/welcome/closed");

  const result = await signInWithSetupLink(db);
  if (!result.ok) {
    if (result.refusal === "setup_link_closed") return back("/welcome/closed");
    // The code only: the detail names the address, and the log is not where it belongs.
    console.warn(`[signin] setup link refused ${result.refusal}`);
    return back(`/signin?refused=${result.refusal}`);
  }

  // The name the confirm page asked for. A blank or overlong one leaves the account as it was: the sign-in stands.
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
