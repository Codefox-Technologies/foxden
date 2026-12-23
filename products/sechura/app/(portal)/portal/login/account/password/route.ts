import { clearOwnPortalPassword, portalRefusal, setOwnPortalPassword } from "@/lib/portal/auth/page";
import { portalSameOrigin } from "@/lib/portal/auth/request";
import { badOrigin, notFoundResponse, portalRoute, seeOther } from "@/lib/portal/auth/routes";
import { portalActorFromToken, readPortalCookie } from "@/lib/portal/auth/session";

export const dynamic = "force-dynamic";

/** Who they are comes from the portal session only. */
export async function POST(req: Request) {
  const ctx = await portalRoute(req);
  if (!ctx) return notFoundResponse();
  if (!portalSameOrigin(req.headers, ctx.origin)) return badOrigin();
  const token = readPortalCookie(req.headers.get("cookie"));
  const actor = token ? await portalActorFromToken(token, ctx.origin) : null;
  if (!actor) return seeOther(ctx.origin, "/portal/login");
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  try {
    if (form.get("intent") === "clear") {
      await clearOwnPortalPassword(actor);
      return seeOther(ctx.origin, "/portal/login/account?cleared=1");
    }
    await setOwnPortalPassword(actor, String(form.get("password") ?? ""));
    return seeOther(ctx.origin, "/portal/login/account?saved=1");
  } catch (e) {
    const r = portalRefusal(e);
    if (!r) throw e;
    return seeOther(ctx.origin, `/portal/login/account?error=${encodeURIComponent(r.code === "reauth_required" ? "reauth" : String(r.details?.reason ?? r.details?.field ?? "invalid"))}`);
  }
}
