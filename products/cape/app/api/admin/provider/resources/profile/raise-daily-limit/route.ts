import { json, requireRole } from "@/lib/admin/http";
import { logAccess } from "@/lib/admin/access-log";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { readProfileBounds } from "@/lib/outbound/provider-profile";
import { accountSetupApi, raiseDailyLimit, RepairRefused, setupUnsupported } from "@/lib/provider";

export const dynamic = "force-dynamic";

/**
 * D11 (founder, stage 3d): raise Cape's own outbound profile's daily spend limit to the install's daily
 * bound (Settings → Calling, USD 25.00 unless changed there). Read back, and access-logged with what it was and what
 * it reads now. 409 `nothing_to_raise` / `resource_not_capes`.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const account = await accountSetupApi(e);
  if ("refused" in account) return account.refused;
  try {
    const raised = await raiseDailyLimit(account.api, { appId: account.appId, bounds: await readProfileBounds(db) });
    await logAccess(db, { userId: user.id, action: "admin.provider.raise_daily_limit", subject: `provider:profile:${raised.id}`, req,
      detail: { field: "daily_spend_limit", was: raised.was, now: raised.now } });
    return json({ raised });
  } catch (error) {
    if (error instanceof RepairRefused) return json({ code: error.code }, 409);
    return json({ code: "raise_failed", detail: error instanceof Error ? error.message.slice(0, 400) : String(error) }, 502);
  }
}
