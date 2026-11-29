import { json, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { activeSetupApi, listOrders, numberTargets, setupUnsupported, type AccountNumber } from "@/lib/provider";

export const dynamic = "force-dynamic";

/**
 * Stage 6 B3: the account's numbers as Telnyx has them — each on Cape's TeXML
 * app, on another connection, or on none — beside the `numbers` row Cape keeps
 * for it, the clients a new one can route to, and the recent orders. Read-only.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const active = await activeSetupApi(e);
  if ("refused" in active) return active.refused;
  const { data } = await active.api.get<{ data: AccountNumber[]; meta?: { total_pages?: number } }>("/v2/phone_numbers", { "page[size]": "250" });
  const { clients, capeNumbers } = await numberTargets(tenantId);
  return json({ appId: active.texmlAppId, clients, orders: await listOrders(),
    numbers: data.map(n => ({ id: n.id, e164: n.phone_number, connectionId: n.connection_id, connectionName: n.connection_name ?? null, status: n.status ?? null,
      onApp: n.connection_id === active.texmlAppId, cape: capeNumbers.get(n.phone_number) ?? null })) });
}
