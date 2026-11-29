import { json, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { activeSetupApi, setupUnsupported, telnyxInventory, verifyTelnyxAccount } from "@/lib/provider";

export const dynamic = "force-dynamic";

/** Stage 6 B2: the account in use now (the environment's or the saved one), read-only — its balance and what is on it. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  const active = await activeSetupApi(e);
  if ("refused" in active) return active.refused;
  const verified = await verifyTelnyxAccount(active.api, { publicKey: active.publicKey, accountSid: active.accountSid });
  if (!verified.ok) return json(verified.refusal, 422);
  return json({ balance: verified.balance, inventory: await telnyxInventory(active.api, e.BASE_URL), texmlAppId: active.texmlAppId, connectionId: active.connectionId });
}
