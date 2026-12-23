import { requestMeta } from "@/lib/portal/auth/page";
import { consumePortalLink } from "@/lib/portal/auth/magic-link";
import { portalSameOrigin } from "@/lib/portal/auth/request";
import { badOrigin, notFoundResponse, portalRoute, safePortalPath, seeOther, withNext } from "@/lib/portal/auth/routes";
import { portalCookie } from "@/lib/portal/auth/session";

export const dynamic = "force-dynamic";

/**
 * A POST from the landing page, never the emailed GET: link scanners open links. With several identities, a
 * missing or foreign `account` spends nothing and asks again.
 */
export async function POST(req: Request) {
  const ctx = await portalRoute(req);
  if (!ctx) return notFoundResponse();
  if (!portalSameOrigin(req.headers, ctx.origin)) return badOrigin();
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const token = String(form.get("token") ?? "");
  const account = String(form.get("account") ?? "").trim() || null;
  const next = safePortalPath(form.get("next"));
  const r = await consumePortalLink(token, ctx.origin, account, requestMeta(req));
  if (!r.ok) {
    return seeOther(ctx.origin, withNext(r.reason === "choose"
      ? `/portal/login/magic?token=${encodeURIComponent(token)}&error=choose`
      : "/portal/login?error=expired", next));
  }
  return seeOther(ctx.origin, next ?? "/portal", portalCookie(r.session.token, ctx.origin));
}
