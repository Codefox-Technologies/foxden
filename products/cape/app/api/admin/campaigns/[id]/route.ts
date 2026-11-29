import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { db } from "@/lib/db/client";
import { campaignDetail, updateCampaign } from "@/lib/campaigns/admin";
import { campaignPatch } from "@/lib/campaigns/validate";

export const dynamic = "force-dynamic";

/**
 * Plan 03 P7: one campaign. Admin only.
 *   GET   → { campaign: CampaignDetail } · 404
 *   PATCH `CampaignPatch` → { campaign } · 400 { issues } (rules against the set they'll be read with) · 404
 *         · 409 { code: "stale_version" | "archived" | "has_lists" | "no_line" | "outcome_set_unavailable" }. Access-logged.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  const campaign = PATH_ID.test(id) ? await campaignDetail(db, tenantId, id) : null;
  return campaign ? json({ campaign }) : json({ code: "not_found" }, 404);
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const body = await readBody(req, campaignPatch);
  if (body instanceof Response) return body;
  const r = await updateCampaign({ userId: user.id, meta: requestMeta(req) }, tenantId, id, body);
  if (r.status === "ok") return json({ campaign: r.campaign });
  if (r.status === "invalid") return invalid(r.issues);
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  return json({ code: r.code }, 409);
}
