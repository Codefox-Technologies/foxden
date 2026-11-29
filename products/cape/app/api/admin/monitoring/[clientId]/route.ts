import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { monitoringPut, putMonitoring } from "@/lib/admin/monitoring";

export const dynamic = "force-dynamic";

/** Stage 5e (D3): tell agents when a lead listens (the default), or silent listening on the admin's written confirmation. */
export async function PUT(req: Request, ctx: { params: Promise<{ clientId: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const { clientId } = await ctx.params;
  if (!PATH_ID.test(clientId)) return invalid([{ path: "clientId", message: "invalid_id" }]);
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, monitoringPut);
  if (body instanceof Response) return body;
  const saved = await putMonitoring({ userId: user.id, req }, tenantId, clientId, body);
  return saved ? json(saved) : json({ code: "not_found" }, 404);
}
