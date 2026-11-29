import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { fennecView, linkPut, saveLink } from "@/lib/fennec/admin";

export const dynamic = "force-dynamic";

/**
 * Plan 06 P1: switch one client's Fennec link and name its Fennec org. PUT { enabled, orgId } → FennecView |
 * 409 { code: "not_configured" } (switching on without CAPE_FENNEC_SECRET) | 404. Logged `admin.fennec.update`.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ clientId: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const { clientId } = await ctx.params;
  if (!PATH_ID.test(clientId)) return invalid([{ path: "clientId", message: "invalid_id" }]);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, linkPut);
  if (body instanceof Response) return body;
  const saved = await saveLink({ userId: user.id, req }, tenantId, clientId, body);
  if (saved === "not_found") return json({ code: "not_found" }, 404);
  if (saved === "not_configured") return json({ code: "not_configured" }, 409);
  return json(await fennecView(tenantId));
}
