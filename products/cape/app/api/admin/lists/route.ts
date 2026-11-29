import { json, requireRole, theTenant } from "@/lib/admin/http";
import { listLists } from "@/lib/lists/admin";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/**
 * Plan 03 P6: Settings → Lists. Admin only.
 *   GET → `ListsResponse` (lib/lists/types.ts): the lists, saved templates, the clients and their lines, whether D9 can back a
 *   sales list, Settings → Calling's purposes per team, and the upload's limits. The upload itself is `POST …/lists/upload`.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  // `outboundOn`: the engine's own CAPE_OUTBOUND (0081's /outbound-status), so "ready to call" is never said where every dial is
  // refused (`outbound_off`). Not answering, or idle for want of a phone provider: nothing is said here rather than guessed.
  const server = await outboundServer();
  return json({ ...await listLists(tenantId), outboundOn: server && !server.providerUnconfigured ? server.on : undefined });
}
