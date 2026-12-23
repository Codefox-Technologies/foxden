import { portalSameOrigin } from "@/lib/portal/auth/request";
import { badOrigin, notFoundResponse, portalRoute, seeOther } from "@/lib/portal/auth/routes";
import { clearedPortalCookie, destroyPortalSession, readPortalCookie } from "@/lib/portal/auth/session";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const ctx = await portalRoute(req, { evenWhenOff: true });
  if (!ctx) return notFoundResponse();
  if (!portalSameOrigin(req.headers, ctx.origin)) return badOrigin();
  const token = readPortalCookie(req.headers.get("cookie"));
  if (token) await destroyPortalSession(token);
  return seeOther(ctx.origin, "/portal/login", clearedPortalCookie(ctx.origin));
}
