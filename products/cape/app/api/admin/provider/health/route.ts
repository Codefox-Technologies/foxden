import { json, requireRole } from "@/lib/admin/http";
import { env, twilioCredentials } from "@/lib/config/env";
import { accountSetupApi, providerHealth, type Health } from "@/lib/provider";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

export const dynamic = "force-dynamic";

/** One answer a minute per process: the checks are a dozen Telnyx reads under small per-endpoint limits. */
const CACHE_MS = 60_000;
let cache: { key: string; at: number; health: Health } | null = null;

/**
 * Stage 6 B5: the phone provider's health checklist — read only, cached 60 s
 * (`?fresh=1` asks again, at most twice a minute per admin).
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = env();
  // The checklist is Telnyx's. Another driver is not a fault to report as one (Setup reads this on every load): it is
  // configured by the environment, and the answer says whether its credentials are there at all.
  if (e.CAPE_VOICE_DRIVER !== "telnyx") return json({ health: null, driver: e.CAPE_VOICE_DRIVER, configured: twilioCredentials(e) !== null });
  const account = await accountSetupApi(e);
  if ("refused" in account) return account.refused;
  const key = [account.source, account.accountSid, account.appId, account.connectionId, account.publicKey].join("|");
  const fresh = new URL(req.url).searchParams.get("fresh") === "1" && rateLimit("provider-health", user.id, { max: 2, windowMs: 60_000 });
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return json({ health: cache.health, cached: true });
  const health = await providerHealth({ api: account.api, env: e, accountSid: account.accountSid, publicKey: account.publicKey, appId: account.appId,
    connectionId: account.connectionId, selfCheck: async () => {
      const res = await fetch(`${e.BASE_URL}/api/healthz`, { signal: AbortSignal.timeout(5000), cache: "no-store" });
      return { ok: res.ok, detail: `HTTP ${res.status}` };
    } });
  cache = { key, at: Date.now(), health };
  return json({ health, cached: false });
}
