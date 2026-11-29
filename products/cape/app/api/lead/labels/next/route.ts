import { requestMeta } from "@/lib/admin/access-log";
import { json, requireRole, theTenant } from "@/lib/admin/http";
import { nextToLabel } from "@/lib/ai/labels";

export const dynamic = "force-dynamic";

/**
 * Plan 05 A4: the next call for this lead to label blind — its transcript and its outcome set, nothing else (no AI
 * summary or suggestion, no saved outcome, no agent). Leads and admins. The read is access-logged `call.transcript_view`.
 *   GET → { call: LabelCall | null, done: { mine, total } }
 */
export async function GET(req: Request) {
  const lead = await requireRole(req, "lead");
  if (lead instanceof Response) return lead;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json(await nextToLabel(lead, tenantId, requestMeta(req)));
}
