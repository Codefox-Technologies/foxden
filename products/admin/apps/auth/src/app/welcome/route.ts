import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { db } from "@/db/client";
import {
  mintSetupProof,
  setupAttemptLimited,
  setupLinkStillOpen,
  setupProofCookieName,
  setupProofCookieOptions,
  setupTokenMatches,
} from "@/modules/signin/setup-link";

/**
 * Where the setup link lands: `GET /welcome?token=<ADMIN_SETUP_TOKEN>`.
 *
 * **A route handler, never a page, and it answers with no document.** Next
 * writes a page's own address into the HTML it serves, so a page here would
 * repeat the token to whatever reads the page. This reads the token once, for
 * one comparison, and redirects: to `/welcome/continue` with a ten-minute
 * proof in an httpOnly cookie, or to the one plain refusal. The token is in no
 * body, no cookie and no address after this one.
 *
 * **Opening the link signs nobody in and changes nothing here.** A mail
 * scanner, a chat preview and a browser's prefetch all fetch a link before a
 * person does. If this GET minted the session, the first of them would be
 * handed an Owner's cookie, would create the first Owner unattended, and
 * (where a way to sign in is already configured) would shut the link before
 * the person arrived. The sign-in is the POST behind the confirm page's button
 * (`/api/auth/setup`).
 *
 * A wrong token, a missing or repeated one, a shut window, no link at all and
 * a caller who has asked too often get the same redirect, so it never says
 * which.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const to = (path: string) => {
    const response = NextResponse.redirect(appUrl(path));
    response.headers.set("Cache-Control", "no-store");
    return response;
  };

  if (setupAttemptLimited(request)) return to("/welcome/closed");

  // The token first: a wrong one costs a comparison and never a database read.
  const given = new URL(request.url).searchParams.getAll("token");
  if (!setupTokenMatches(given.length === 1 ? given[0] : null)) return to("/welcome/closed");
  if (!(await setupLinkStillOpen(db))) return to("/welcome/closed");

  const proof = mintSetupProof();
  if (!proof) return to("/welcome/closed");

  const response = to("/welcome/continue");
  response.cookies.set(setupProofCookieName(), proof, setupProofCookieOptions());
  return response;
}
