import { setupEnv } from "@/lib/provider/account";
import { json, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { setupUnsupported, twilioHealth, twilioSetupClient, type TwilioHealth } from "@/lib/provider";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { outboundServer } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const CACHE_MS = 60_000;
let cache: { key: string; at: number; health: TwilioHealth } | null = null;

export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e, "twilio");
  if (unsupported) return unsupported;
  const setup = twilioSetupClient(e);
  if (!setup) return json({ code: "twilio_not_configured" }, 409);
  const key = [setup.accountSid, e.TWILIO_API_KEY_SID, e.TWILIO_TWIML_APP_SID, e.TWILIO_PREFLIGHT_APP_SID, e.BASE_URL].join("|");
  const fresh = new URL(req.url).searchParams.get("fresh") === "1" && rateLimit("provider-health", user.id, { max: 2, windowMs: 60_000 });
  if (!fresh && cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return json({ health: cache.health, cached: true });
  const server = await outboundServer();
  const health = await twilioHealth({ client: setup.client, env: e, outboundOn: server?.on ?? null, selfCheck: async () => {
    const res = await fetch(`${e.BASE_URL}/api/healthz`, { signal: AbortSignal.timeout(5000), cache: "no-store" });
    return { ok: res.ok, detail: `HTTP ${res.status}` };
  } });
  cache = { key, at: Date.now(), health };
  return json({ health, cached: false });
}
