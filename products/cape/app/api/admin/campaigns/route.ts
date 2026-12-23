import { invalid, json, readBody, requireRole, theTenant } from "@/lib/admin/http";
import { requestMeta } from "@/lib/admin/access-log";
import { createCampaign, listCampaigns } from "@/lib/campaigns/admin";
import { campaignInput } from "@/lib/campaigns/validate";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  // The engine's own CAPE_OUTBOUND, so "running" is never said where every dial is refused. When it does not answer,
  // nothing is said rather than guessed.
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
