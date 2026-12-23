import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { requestMeta } from "@/lib/portal/auth/page";
import { signInPortalWithPassword } from "@/lib/portal/auth/password";
import { portalSameOrigin } from "@/lib/portal/auth/request";
import { badOrigin, notFoundResponse, portalRoute, safePortalPath, seeOther, withNext } from "@/lib/portal/auth/routes";
import { portalCookie } from "@/lib/portal/auth/session";

export const dynamic = "force-dynamic";

const IP_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

/** Limited per IP here and per credential in the database. One answer for every refusal. */
export async function POST(req: Request) {
  const ctx = await portalRoute(req);
  if (!ctx) return notFoundResponse();
  if (!portalSameOrigin(req.headers, ctx.origin)) return badOrigin();
  const failed = (next: string | null = null) => seeOther(ctx.origin, withNext("/portal/login?error=password", next));
  const meta = requestMeta(req);
  if (!rateLimit("sechura.portal.password", meta.ip ?? "unknown", IP_LIMIT)) return failed();
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const next = safePortalPath(form.get("next"));
  const r = await signInPortalWithPassword(String(form.get("email") ?? ""), String(form.get("password") ?? ""), ctx.origin, meta);
  return r.ok ? seeOther(ctx.origin, next ?? "/portal", portalCookie(r.session.token, ctx.origin)) : failed(next);
}
