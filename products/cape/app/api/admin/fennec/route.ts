import { json, requireRole, theTenant } from "@/lib/admin/http";
import { fennecView } from "@/lib/fennec/admin";

export const dynamic = "force-dynamic";

/**
 * Plan 06 P1: Settings → Fennec. Admin only.
 *   GET → FennecView: whether this server has the link's secret, each client's switch and test, the last 100 deliveries.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json(await fennecView(tenantId));
}
