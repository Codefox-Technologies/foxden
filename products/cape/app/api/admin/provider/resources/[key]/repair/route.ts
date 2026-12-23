import { setupEnv } from "@/lib/provider/account";
import { json, requireRole } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { readProfileBounds } from "@/lib/outbound/provider-profile";
import { accountSetupApi, RepairRefused, repairResource, RESOURCE_KEYS, setupUnsupported, type ResourceKey } from "@/lib/provider";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const { key } = await ctx.params;
  if (!RESOURCE_KEYS.includes(key as ResourceKey)) return json({ code: "not_found" }, 404);
  const account = await accountSetupApi(e);
  if ("refused" in account) return account.refused;
  const target = { baseUrl: e.BASE_URL, orgName: e.ORG_NAME, appId: account.appId, connectionId: account.connectionId, bounds: await readProfileBounds(db) };
  try {
    const resource = await repairResource(account.api, target, key as ResourceKey);
    await logAccess(db, { userId: user.id, action: "admin.provider.repair", subject: `provider:${key}`, req, detail: { key, id: resource.id } });
    return json({ resource });
  } catch (error) {
    if (error instanceof RepairRefused) return json({ code: error.code }, 409);
    return json({ code: "repair_failed", detail: error instanceof Error ? error.message.slice(0, 400) : String(error) }, 502);
  }
}
