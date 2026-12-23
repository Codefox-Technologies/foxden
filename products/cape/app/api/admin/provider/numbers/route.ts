import { setupEnv } from "@/lib/provider/account";
import { copySources } from "@/lib/admin/attach-line";
import { countryOf } from "@/lib/outbound/number";
import { allPages } from "@/lib/provider/telnyx/idle";
import { json, requireRole, theTenant } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { activeSetupApi, listOrders, numberTargets, setupUnsupported, type AccountNumber } from "@/lib/provider";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const tenantId = await theTenant();
  if (tenantId instanceof Response) return tenantId;
  const active = await activeSetupApi(e);
  if ("refused" in active) return active.refused;
  const data = await allPages<AccountNumber>(active.api, "/v2/phone_numbers");
  const { clients, capeNumbers } = await numberTargets(tenantId);
  return json({ appId: active.texmlAppId, clients, orders: await listOrders(),
    sources: await copySources(tenantId),
    numbers: data.map(n => ({ id: n.id, e164: n.phone_number, country: countryOf(n.phone_number), connectionId: n.connection_id, connectionName: n.connection_name ?? null, status: n.status ?? null,
      onApp: n.connection_id === active.texmlAppId, cape: capeNumbers.get(n.phone_number) ?? null })) });
}
