import { bootstrapAdmin, needsSetup, setupTokenOk } from "@/lib/auth/bootstrap";
import { firstBoot } from "@/lib/auth/codefox";
import { setSessionCookie } from "@/lib/auth/cookies";
import { backToForm, clientIp, isSameOrigin, postAuthUrl } from "@/lib/auth/request-guard";
import { createSession } from "@/lib/auth/session";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";

/**
 * The setup link's token is kept only once it has been proven right: a wrong one is never echoed into a URL. With Codefox
 * sign-in configured this is refused, token or not: the first admin is then `SEED_OWNER_EMAIL`'s sign-in.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const ip = clientIp(req);
  const form = await req.formData();
  const given = form.get("token"), next = form.get("next");
  const token = typeof given === "string" && setupTokenOk(given) ? given : null;
  if (!rateLimit("setup", ip ?? "unknown", { max: 10, windowMs: 600_000 })) return backToForm("/setup", "rate_limited", { next, token });
  if (!(await needsSetup(db))) return backToForm("/login", null, { next });
  if (firstBoot().by !== "password") return backToForm("/setup", null, { next });
  if (!setupTokenOk(given)) return backToForm("/setup", "setup_token_required", { next });
  const email = String(form.get("email") ?? "").trim();
  const name = String(form.get("name") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !name || !password) return backToForm("/setup", "missing_details", { next, token });
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) return backToForm("/setup", "weak_password", { next, token });

  const user = await bootstrapAdmin(db, { email, name, password }).catch((e: unknown) => {
    if (e instanceof Error && e.message.startsWith("Registration is closed")) return null;
    throw e;
  });
  // Someone else finished first boot between the check above and this insert.
  if (!user) return backToForm("/login", null, { next });
  const { token: session } = await createSession(db, user.id, {
    ip,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
  await setSessionCookie(session);
  return Response.redirect(postAuthUrl(next), 303);
}
