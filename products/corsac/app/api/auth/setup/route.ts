import { bootstrapAdmin, createSession, MIN_PASSWORD_LENGTH, needsSetup, setupTokenOk } from "@/lib/auth";
import { firstBoot } from "@/lib/auth/codefox";
import { setSessionCookie } from "@/lib/auth/cookies";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { urlOn } from "@codefox/shared/http/base-path.ts";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  if (!rateLimit("setup", clientIp(req) ?? "unknown", { max: 10, windowMs: 10 * 60_000 })) {
    return new Response("Too many attempts. Try again later.", { status: 429 });
  }
  if (!(await needsSetup(db))) {
    return new Response("Setup is closed: this instance already has users", { status: 403 });
  }
  // With a sign-in door (Codefox, Google or Microsoft) the first admin is SEED_OWNER_EMAIL's sign-in, never a password
  // (`lib/auth/sso.ts`): back to /setup, which says who and how.
  if (firstBoot().by !== "password") return Response.redirect(urlOn(env().BASE_URL, "/setup"), 303);
  const form = await req.formData();
  // The password first boot opens only with the setup link's token (`setupTokenOk`); a wrong one is never echoed back.
  if (!setupTokenOk(form.get("token"))) {
    return Response.redirect(urlOn(env().BASE_URL, "/setup?error=setup_token_required"), 303);
  }
  const email = String(form.get("email") ?? "").trim();
  const name = String(form.get("name") ?? "").trim();
  const password = String(form.get("password") ?? "");
  // The form refuses these before sending; a post that skips it goes back to the form with what was typed (never the
  // password) and a sentence, rather than a bare 400 or the password policy's 500.
  const refused = !email || !name || !password ? "missing" : password.length < MIN_PASSWORD_LENGTH ? "password_short" : null;
  if (refused) {
    const back = urlOn(env().BASE_URL, "/setup");
    back.searchParams.set("token", String(form.get("token")));
    back.searchParams.set("error", refused);
    if (name) back.searchParams.set("name", name);
    if (email) back.searchParams.set("email", email);
    return Response.redirect(back, 303);
  }
  const user = await bootstrapAdmin(db, { email, name, password });
  const { token } = await createSession(db, user.id, {
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  await setSessionCookie(token);
  // BASE_URL, never req.url (Next reconstructs req.url from its internal
  // origin behind the host nginx — same rule as the Google callback).
  return Response.redirect(urlOn(env().BASE_URL, "/"), 303);
}
