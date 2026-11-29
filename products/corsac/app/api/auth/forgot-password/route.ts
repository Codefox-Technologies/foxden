import { createPasswordReset } from "@/lib/auth";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { passwordResetEmail } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { signInDoors } from "@/lib/auth/codefox";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/**
 * Request a password reset. Unauthenticated, so the answer is the same
 * sentence whatever the address: a known account and an unknown one both
 * redirect to the sent screen, and `createPasswordReset` generates and hashes
 * a token either way so the two do not diverge in timing either.
 *
 * The row and its email are ONE transaction, the invite rule: an emailed
 * token always has a row behind it, and a row is never orphaned without its
 * mail. The raw token exists only in the URL inside the enqueued message.
 */
export async function POST(req: Request) {
  // Same posture as /login and /setup: a cross-origin form POST is refused,
  // and the per-IP bucket caps address enumeration and mail flooding alike.
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  // No password door, no reset mail (the playground): nothing is sent to anyone.
  if (!signInDoors().password) return Response.redirect(urlOn(env().BASE_URL, "/login"), 303);
  if (!rateLimit("reset", clientIp(req) ?? "unknown", { max: 10, windowMs: 10 * 60_000 })) {
    return new Response("Too many attempts. Try again later.", { status: 429 });
  }
  const form = await req.formData();
  const email = String(form.get("email") ?? "").trim();
  if (email) {
    await db.transaction(async (tx) => {
      const raw = await createPasswordReset(tx, email);
      if (!raw) return; // no such account — the screen below says the same thing anyway
      await enqueueJob(tx, "email.send", {
        ...passwordResetEmail({ to: email, url: `${env().BASE_URL}/reset-password/${raw}` }),
      });
    });
  }
  // BASE_URL, never req.url (Next reconstructs req.url from its internal
  // origin behind the host nginx — same rule as the Google callback).
  return Response.redirect(urlOn(env().BASE_URL, "/forgot-password?sent=1"), 303);
}
