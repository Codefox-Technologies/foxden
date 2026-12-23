import { json, requireRole, theTenant } from "@/lib/admin/http";
import { db } from "@/lib/db/client";
import { outboundStatus } from "@/lib/admin/calling";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Every layer an outbound call passes. It carries no personal data (the GET with the consent ledger is the logged read). */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  return json({ status: await outboundStatus(db, tenantId, await outboundServer()) });
}
