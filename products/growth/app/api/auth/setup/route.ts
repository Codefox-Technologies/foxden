import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { urlOn } from "@codefox/shared/http/base-path.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { bootstrapAdmin, needsSetup, setupTokenOk } from "@/lib/auth/bootstrap";
import { firstBoot } from "@/lib/auth/codefox";
import { auth, HOME } from "@/lib/auth/kit";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";

/** What the form keeps never includes the password. */
function back(error: string, form: FormData): Response {
  const url = urlOn(env().BASE_URL, "/setup");
  url.searchParams.set("error", error);
  for (const key of ["token", "name", "email"] as const) {
    const value = form.get(key);
    if (typeof value === "string" && value.trim()) url.searchParams.set(key, value.trim());
  }
  const next = safeReturnPath(form.get("next"));
  if (next) url.searchParams.set("next", next);
  return Response.redirect(url.href, 303);
}

/**
 * Only while no person exists (a second visit is refused, 403), only where no door through Admin makes the first
 * manager instead, and only with the setup link's token.
 */
export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  if (!rateLimit("setup", clientIp(req) ?? "unknown", { max: 10, windowMs: 10 * 60_000 })) {
    return new Response("Too many attempts. Try again later.", { status: 429 });
  }
  const db = getDb();
  if (!(await needsSetup(db))) return Response.json({ code: "already_set_up" }, { status: 403 });
  if (firstBoot().by !== "password") return Response.redirect(urlOn(env().BASE_URL, "/setup").href, 303);

  const form = await req.formData();
  // A wrong token is never echoed back.
  if (!setupTokenOk(form.get("token"))) return Response.redirect(urlOn(env().BASE_URL, "/setup?error=setup_token_required").href, 303);
  const name = String(form.get("name") ?? "").trim();
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  // The no-script path and the backstop: the fields say this before the form is sent.
  if (!name || !email.includes("@")) return back("missing", form);
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) return back("password_length", form);

  const user = await bootstrapAdmin(db, { email, name, password });
  // Lost a race with another first boot: whoever won is the manager, and this browser signs in like anyone else.
  if (!user) return Response.json({ code: "already_set_up" }, { status: 403 });
  await auth.startSession(user, req);
  return Response.redirect(urlOn(env().BASE_URL, safeReturnPath(form.get("next")) ?? HOME).href, 303);
}
