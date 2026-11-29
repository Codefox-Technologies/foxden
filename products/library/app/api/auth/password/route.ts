import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { signIn } from "@/lib/auth/cookies";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { usePasswordLink } from "@/lib/people/people";

/** Spends a set-your-password link an admin made, and signs the person in. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const form = await req.formData();
  const token = String(form.get("token") ?? "");
  const back = (path: string) => Response.redirect(new URL(path, env().BASE_URL), 303);
  // The login door's limit: guessing a link costs a lookup each time, and a live one argon2's hash.
  if (!rateLimit("password-link", clientIp(req) ?? "unknown", { max: 10, windowMs: 10 * 60_000 })) return back(`/password/${encodeURIComponent(token)}?error=too_many`);
  const password = String(form.get("password") ?? "");
  // The form asks for it twice; a post that sent both and they differ sets nothing (the link stays live).
  const confirm = form.get("confirm");
  if (confirm !== null && String(confirm) !== password) return back(`/password/${encodeURIComponent(token)}?error=mismatch`);
  let user;
  try {
    user = await usePasswordLink(getDb(), token, password);
  } catch {
    return back(`/password/${encodeURIComponent(token)}?error=password`);
  }
  if (!user) return back(`/password/${encodeURIComponent(token)}`);
  await signIn(user, req);
  return back("/");
}
