import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { canManage, requireApiUser } from "@/lib/auth/require";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { GROWTH_UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Only while Growth runs alone: connected, Admin updates every product, so this answers 404. The
 * automatic-updates switch is the box updater's, so there is no PATCH.
 */
async function refused(action: "read" | "apply", req?: Request): Promise<Response | null> {
  // A same-site page elsewhere (another product's host) must not start an update with a manager's cookie.
  if (action === "apply" && req && !isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  if (serverSetupUrl()) return Response.json({ code: "in_admin" }, { status: 404 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (!canManage(user)) return Response.json({ code: "forbidden" }, { status: 403 });
  return null;
}

export const { GET, POST } = updatesRoute({ updater: GROWTH_UPDATER, guard: refused });
