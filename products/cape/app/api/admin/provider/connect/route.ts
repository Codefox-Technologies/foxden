import { checkAccount, setupEnv } from "@/lib/provider/account";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { envManagesTelnyx } from "@/lib/config/provider";
import { savedApiKey, setupApi, setupUnsupported } from "@/lib/provider";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { connectBody } from "../schema";

export const dynamic = "force-dynamic";

/**
 * Verifies the account and lists what is on it. Writes nothing, to Telnyx or here. Paced per admin: Telnyx's own limits
 * are small.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  if (envManagesTelnyx(e)) return json({ code: "provider_env_managed" }, 409);
  const body = await readBody(req, connectBody);
  if (body instanceof Response) return body;
  if (!rateLimit("provider-connect", user.id, { max: 10, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const apiKey = body.apiKey ?? await savedApiKey(e);
  if (apiKey === null) return json({ code: "api_key_required", field: "apiKey" }, 422);
  const api = setupApi(e, apiKey);
  const checked = await checkAccount(e, api, body);
  if (checked.refused) return checked.refused;
  return json({ balance: checked.balance, inventory: checked.inventory, accountSid: checked.accountSid });
}
