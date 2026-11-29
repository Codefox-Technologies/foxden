import { json, requireRole, theTenant } from "@/lib/admin/http";
import { db } from "@/lib/db/client";
import { outboundStatus } from "@/lib/admin/calling";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/**
 * 0081: the Setup checklist's "Outbound calling" step — every layer an outbound call passes (`outboundStatus`): the
 * engine's own switch and line, the countries, who may make which calls, the hours, and whether a typical call fits the
 * budgets. Admin only. It carries no personal data (Settings → Calling's GET, with the consent ledger, is the logged read).
 *   GET → { status }
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ status: await outboundStatus(db, tenantId, await outboundServer()) });
}
