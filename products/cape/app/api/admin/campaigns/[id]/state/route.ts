import { invalid, json, PATH_ID, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { moveCampaign } from "@/lib/campaigns/admin";
import { leadsInFlightWords } from "@/lib/campaigns/types";
import { campaignState } from "@/lib/campaigns/validate";

export const dynamic = "force-dynamic";

/**
 * `POST /api/admin/campaigns/[id]/state` (plan 03 P7): `CampaignStatePost` — draft → active ⇄ paused; any → archived (final).
 *   200 { campaign } · 400 { issues } · 404 · 409 { code: "invalid_transition" | "stale_version" | "outcome_set_unavailable"
 *   | "no_caller_id" | "leads_in_flight" (with `inFlight`, the count, and `message`) }. Access-logged.
 * A pause is read by the admission at the next evaluation: a call already decided is refused at its fence.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const { id } = await ctx.params;
  if (!PATH_ID.test(id)) return json({ code: "not_found" }, 404);
  const body = await readBody(req, campaignState);
  if (body instanceof Response) return body;
  const r = await moveCampaign({ userId: user.id, meta: requestMeta(req) }, tenantId, id, body);
  if (r.status === "ok") return json({ campaign: r.campaign });
  if (r.status === "invalid") return invalid(r.issues);
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  return json({ code: r.code, ...(r.inFlight !== undefined ? { inFlight: r.inFlight, message: leadsInFlightWords(r.inFlight) } : {}) }, 409);
}
