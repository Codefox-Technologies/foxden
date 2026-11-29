import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { retryAiJob } from "@/lib/ai/jobs";

export const dynamic = "force-dynamic";

/**
 * Plan 05 A1: Retry a failed or dead AI job — fresh attempts, a new ownership generation, after the call is judged
 * again (review 7b C1). Admin only.
 *   → { status: "queued" } | 404 | 409 { code: "not_retryable" } | 409 { code: "excluded", reason } (the call may no longer go, and now says why)
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const result = await retryAiJob({ userId: user.id, log: tx => logAccess(tx, { userId: user.id, action: "admin.ai_job.retry", subject: `job:${id}`, req }) }, tenantId, id);
  if (result.status === "queued") return json({ status: "queued" });
  if (result.status === "not_found") return json({ code: "not_found" }, 404);
  return json(result.status === "excluded" ? { code: "excluded", reason: result.reason } : { code: result.status }, 409);
}
