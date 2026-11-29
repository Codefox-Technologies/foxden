import { json, requireRole } from "@/lib/admin/http";
import { listAlerts } from "@/lib/lead/alerts";

export const dynamic = "force-dynamic";

/** Plan 04 Phase 1: the lead's Alerts list — the last 7 days of `alert.raised`, open ones first. */
export async function GET(req: Request) {
  const user = await requireRole(req, "lead");
  if (user instanceof Response) return user;
  return json(await listAlerts());
}
