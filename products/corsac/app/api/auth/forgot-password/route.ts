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
 * The answer is the same for a known and an unknown address, and `createPasswordReset` generates and hashes a
 * token either way so timing does not differ.
 * The row and its email are one transaction. The raw token exists only in the URL inside the enqueued message.
 */
export async function POST(req: Request) {
  // The per-IP bucket caps address enumeration and mail flooding alike.
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  // No password door, so no reset mail.
  if (!signInDoors().password) return Response.redirect(urlOn(env().BASE_URL, "/login"), 303);
  if (!rateLimit("reset", clientIp(req) ?? "unknown", { max: 10, windowMs: 10 * 60_000 })) {
    return new Response("Too many attempts. Try again later.", { status: 429 });
  }
  const form = await req.formData();
  const email = String(form.get("email") ?? "").trim();
  if (email) {
    await db.transaction(async (tx) => {
      const raw = await createPasswordReset(tx, email);
      if (!raw) return; // No such account: the answer below is the same.
      await enqueueJob(tx, "email.send", {
        ...passwordResetEmail({ to: email, url: `${env().BASE_URL}/reset-password/${raw}` }),
      });
    });
  }
  // BASE_URL, never req.url: behind nginx Next rebuilds req.url from its internal origin.
  return Response.redirect(urlOn(env().BASE_URL, "/forgot-password?sent=1"), 303);
}
