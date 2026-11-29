import { bootstrapAdmin, needsSetup, setupTokenOk } from "@/lib/auth/bootstrap";
import { firstBoot } from "@/lib/auth/codefox";
import { setSessionCookie } from "@/lib/auth/cookies";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { createSession } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { setupErrors } from "@/app/setup/rules";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const ip = clientIp(req);
  if (!rateLimit("setup", ip ?? "unknown", { max: 10, windowMs: 600_000 })) {
    return new Response("Too many attempts. Try again later", { status: 429 });
  }
  if (!(await needsSetup(db))) {
    return Response.json({ code: "already_set_up" }, { status: 403 });
  }
  // With a sign-in door (Codefox, or Google) the first admin is SEED_OWNER_EMAIL's sign-in, never a password
  // (`lib/auth/sso.ts`): back to /setup, which says who and how.
  if (firstBoot().by !== "password") return Response.redirect(new URL("/setup", env().BASE_URL).href, 303);

  const form = await req.formData();
  // The password first boot opens only with the setup link's token (`setupTokenOk`); a wrong one is never echoed back.
  if (!setupTokenOk(form.get("token"))) {
    return Response.redirect(new URL("/setup?error=setup_token_required", env().BASE_URL).href, 303);
  }
  const email = String(form.get("email") ?? "").trim();
  const name = String(form.get("name") ?? "").trim();
  const password = String(form.get("password") ?? "");
  const confirm = form.get("confirm");
  // The form checks the same rules (app/setup/rules.ts) before it posts; this is the no-JS path and the backstop.
  // Back to the form with the first refusal named, so /setup puts it under its field. The token goes back too: it
  // is the one this browser just posted, already checked above.
  const invalid = Object.values(setupErrors(
    { email, name, password, confirm: confirm === null ? null : String(confirm) },
    { min: MIN_PASSWORD_LENGTH, max: MAX_PASSWORD_LENGTH },
  ))[0];
  if (invalid) {
    const back = new URL("/setup", env().BASE_URL);
    back.searchParams.set("error", invalid);
    const token = form.get("token");
    if (typeof token === "string" && token) back.searchParams.set("token", token);
    const next = safeReturnPath(form.get("next"));
    if (next) back.searchParams.set("next", next);
    return Response.redirect(back.href, 303);
  }

  const user = await bootstrapAdmin(db, { email, name, password });
  const { token } = await createSession(db, user.id, {
    ip,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  await setSessionCookie(token);
  return Response.redirect(new URL(safeReturnPath(form.get("next")) ?? "/forms", env().BASE_URL).href, 303);
}
