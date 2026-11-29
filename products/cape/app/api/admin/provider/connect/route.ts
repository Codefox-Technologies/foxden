import { json, readBody, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { envManagesTelnyx } from "@/lib/config/provider";
import { savedApiKey, setupApi, setupUnsupported, telnyxInventory, verifyTelnyxAccount } from "@/lib/provider";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { connectBody } from "../schema";

export const dynamic = "force-dynamic";

/**
 * Connect and verify (stage 6 B2): the balance (the key is valid), the TeXML
 * account check (the account id is the key's), the public key's Ed25519 shape,
 * then a read-only inventory — apps, credential connections, outbound
 * profiles, numbers. Writes nothing, to Telnyx or here; saving is `PUT
 * /api/admin/provider`. Paced per admin: Telnyx's own limits are small.
 */
export async function POST(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  if (envManagesTelnyx(e)) return json({ code: "provider_env_managed" }, 409);
  const body = await readBody(req, connectBody);
  if (body instanceof Response) return body;
  if (!rateLimit("provider-connect", user.id, { max: 10, windowMs: 60_000 })) return json({ code: "rate_limited" }, 429);
  const apiKey = body.apiKey ?? await savedApiKey(e);
  if (apiKey === null) return json({ code: "api_key_required", field: "apiKey" }, 422);
  const api = setupApi(e, apiKey);
  const verified = await verifyTelnyxAccount(api, body);
  if (!verified.ok) return json(verified.refusal, 422);
  return json({ balance: verified.balance, inventory: await telnyxInventory(api, e.BASE_URL) });
}
