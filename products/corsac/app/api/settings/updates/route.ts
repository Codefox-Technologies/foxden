import { updatesRoute } from "@codefox/shared/updates/settings-route.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { CORSAC_UPDATER } from "@/lib/updater";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Admins only. The automatic-updates switch is the box updater's (`foxden update --auto on|off`), so there is
 * no PATCH.
 */
async function admin(): Promise<Response | null> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (user.role !== "admin") return Response.json({ code: "forbidden" }, { status: 403 });
  return null;
}

export const { GET, POST } = updatesRoute({ updater: CORSAC_UPDATER, guard: admin });
