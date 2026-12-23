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
 * Where the setup link lands. **A route handler, never a page**: Next writes a page's address into its HTML,
 * which would repeat the token. It reads the token once and redirects, to `/welcome/continue` with a
 * ten-minute proof in an httpOnly cookie or to one plain refusal. The token is in no body, no cookie and no
 * address after this one.
 * **Opening the link signs nobody in**: mail scanners, chat previews and prefetch open it first, and would be
 * handed an Owner's cookie. The sign-in is the POST behind the confirm page (`/api/auth/setup`).
 * A wrong, missing or repeated token, a shut window and too many tries all get the same redirect, so it never
 * says which.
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
