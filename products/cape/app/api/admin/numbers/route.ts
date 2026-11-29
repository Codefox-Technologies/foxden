import { json, requireRole } from "@/lib/admin/http";
import { listNumbers } from "@/lib/admin/numbers";
import { driverConfig } from "@/lib/driver/config";
import { soleTenantId } from "@/lib/worklist/query";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  // The instance's driver rides beside the list: each number's readiness LED says whether its own driver is this one.
  return json({ numbers: await listNumbers(await soleTenantId()), instanceDriver: driverConfig().id });
}
