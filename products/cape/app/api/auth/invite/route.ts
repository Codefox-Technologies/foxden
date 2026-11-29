import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { acceptInvite } from "@/lib/admin/users";
import { setSessionCookie } from "@/lib/auth/cookies";
import { clientIp, isSameOrigin, postAuthUrl } from "@/lib/auth/request-guard";
import { createSession } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

/** An invited user sets their name and password through the one-time link (`/invite/<token>`). */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const ip = clientIp(req);
  const form = await req.formData();
  const token = String(form.get("token") ?? "");
  const name = String(form.get("name") ?? "").trim().slice(0, 120);
  const password = String(form.get("password") ?? "");
  const back = (error: string) => Response.redirect(new URL(`/invite/${encodeURIComponent(token)}?error=${error}`, env().CAPE_CONSOLE_ORIGIN ?? env().BASE_URL), 303);
  // Review F5 (screens I3's sibling): the limit lands on the invitation page too, not a bare text page.
  if (!rateLimit("invite", ip ?? "unknown", { max: 10, windowMs: 600_000 })) return back("rate_limited");
  if (!/^[A-Za-z0-9]{32}$/.test(token)) return back("invalid");
  if (!name) return back("details");
  try { assertPasswordPolicy(password); } catch { return back("password"); }
  const result = await acceptInvite(token, name, await hashPassword(password));
  if (result.status !== "ok") return back("invalid");
  const { token: session } = await createSession(db, result.userId, { ip, userAgent: req.headers.get("user-agent") ?? undefined });
  await setSessionCookie(session);
  return Response.redirect(postAuthUrl(null), 303);
}
