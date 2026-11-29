import { json, PATH_ID, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { campaignLeads } from "@/lib/campaigns/admin";
import type { CampaignLeadState } from "@/lib/campaigns/types";

export const dynamic = "force-dynamic";

/**
 * `GET /api/admin/campaigns/[id]/leads?state=&page=` (plan 03 P7) → `CampaignLeadsPage`: the campaign's leads, 100 a page,
 * with where the retry rules left each (when, which number, why held or closed). Names: the read is access-logged.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const q = new URL(req.url).searchParams;
  const page = await campaignLeads({ userId: user.id, meta: requestMeta(req) }, tenantId, id,
    { state: (q.get("state") || null) as CampaignLeadState | null, page: Number(q.get("page")) || 1 });
  return page ? json(page) : json({ code: "not_found" }, 404);
}
