import { json, requireRole, theTenant } from "@/lib/admin/http";
import { listAiJobs } from "@/lib/ai/jobs";

export const dynamic = "force-dynamic";

const STATUSES = new Set(["pending", "running", "done", "failed", "dead"]);

/** Plan 05 A1: Settings → AI's jobs table, newest first — codes, never transcript text. `?status=` filters. Admin only. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const status = new URL(req.url).searchParams.get("status");
  return json({ jobs: await listAiJobs(tenantId, status && STATUSES.has(status) ? status : undefined) });
}
