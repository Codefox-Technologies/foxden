import { json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { patchLead } from "@/lib/campaigns/admin";
import { leadPatch } from "@/lib/campaigns/validate";

export const dynamic = "force-dynamic";

/**
 * `PATCH /api/admin/campaigns/[id]/leads/[leadId]` (plan 03 P7): `CampaignLeadPatch` — the lead's own caller ID (the chain's
 * first link; null removes it), and/or `release: { reason }` for a lead held for a person (CB-24).
 *   200 { lead: CampaignLeadRow } · 400 · 404 · 409 { code: "no_line" | "not_held" }. Each change access-logged.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string; leadId: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id, leadId } = await ctx.params;
  if (!PATH_ID.test(id) || !PATH_ID.test(leadId)) return json({ code: "not_found" }, 404);
  const body = await readBody(req, leadPatch);
  if (body instanceof Response) return body;
  const r = await patchLead({ userId: user.id, meta: requestMeta(req) }, tenantId, id, leadId, body);
  if (r.status === "ok") return json({ lead: r.lead });
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  return json({ code: r.code }, 409);
}
