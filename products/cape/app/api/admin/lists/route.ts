import { json, requireRole, theTenant } from "@/lib/admin/http";
import { listLists } from "@/lib/lists/admin";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  // The engine's own CAPE_OUTBOUND, so "ready to call" is never said where every dial is refused. When it does not
  // answer, nothing is said rather than guessed.
  const server = await outboundServer();
  return json({ ...await listLists(tenantId), outboundOn: server && !server.providerUnconfigured ? server.on : undefined });
}
