import { json, requireRole, theTenant } from "@/lib/admin/http";
import { fennecView } from "@/lib/fennec/admin";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json(await fennecView(tenantId));
}
