import { json, requireRole, theTenant } from "@/lib/admin/http";
import { listMonitoring } from "@/lib/admin/monitoring";

export const dynamic = "force-dynamic";

/** Stage 5e (D3): each client's monitoring notice — Settings → Recording's Monitoring section. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ clients: await listMonitoring(tenantId) });
}
