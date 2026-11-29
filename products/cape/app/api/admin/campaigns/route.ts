import { invalid, json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { createCampaign, listCampaigns } from "@/lib/campaigns/admin";
import { campaignInput } from "@/lib/campaigns/validate";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/**
 * Plan 03 P7: Settings → Campaigns (`lib/campaigns/types.ts`). Admin only.
 *   GET  → `CampaignsResponse`: the campaigns with their lead counts, the outbound sets a campaign can use, the clients and
 *          their lines, the lists that can join one, the system outcomes a rule can name, the limits and the defaults.
 *   POST `CampaignPost` → 201 { campaign: CampaignDetail } — a draft · 400 { code: "invalid_request", issues }
 *        · 409 { code: "no_line" | "outcome_set_unavailable" }. Access-logged.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  // `outboundOn`: the engine's own CAPE_OUTBOUND (0081's /outbound-status), so "running" is never said where every dial is
  // refused (`outbound_off`). Not answering, or idle for want of a phone provider: nothing is said here rather than guessed.
  const server = await outboundServer();
  return json({ ...await listCampaigns(tenantId), outboundOn: server && !server.providerUnconfigured ? server.on : undefined });
}

export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const body = await readBody(req, campaignInput);
  if (body instanceof Response) return body;
  const r = await createCampaign({ userId: user.id, meta: requestMeta(req) }, tenantId, body);
  if (r.status === "ok") return json({ campaign: r.campaign }, 201);
  if (r.status === "invalid") return invalid(r.issues);
  if (r.status === "not_found") return json({ code: "not_found" }, 404);
  return json({ code: r.code }, 409);
}
