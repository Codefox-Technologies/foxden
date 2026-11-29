import { json, readBody, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { envManagesTelnyx, ProviderCredentialsUnreadable } from "@/lib/config/provider";
import { providerView, saveProviderAccount, savedApiKey, setupApi, setupUnsupported, telnyxInventory, verifyTelnyxAccount } from "@/lib/provider";
import { saveBody } from "./schema";

export const dynamic = "force-dynamic";

/** Stage 6 B1: Settings → Provider — where the phone account comes from, and whether the engine runs on it yet. Never the key. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  return json({ provider: await providerView(env()) });
}

/**
 * Save the account (stage 6 B1/B2): refused while the environment holds any
 * `TELNYX_*` (it is the source; the two are never merged); verified against
 * Telnyx again here, and the chosen TeXML app and credential connection must
 * be on that account. Writes nothing to Telnyx.
 * The engine binds at boot, so the answer says the change is pending.
 */
export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = env();
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  if (envManagesTelnyx(e)) return json({ code: "provider_env_managed" }, 409);
  const body = await readBody(req, saveBody);
  if (body instanceof Response) return body;
  const apiKey = body.apiKey ?? await savedApiKey(e);
  if (apiKey === null) return json({ code: "api_key_required", field: "apiKey" }, 422);
  const api = setupApi(e, apiKey);
  const verified = await verifyTelnyxAccount(api, body);
  if (!verified.ok) return json(verified.refusal, 422);
  const inventory = await telnyxInventory(api, e.BASE_URL);
  if (body.texmlAppId !== null && !inventory.apps.some(a => a.id === body.texmlAppId)) return json({ code: "app_not_on_account", field: "texmlAppId" }, 422);
  if (body.connectionId !== null && !inventory.connections.some(c => c.id === body.connectionId)) return json({ code: "connection_not_on_account", field: "connectionId" }, 422);
  try {
    await saveProviderAccount({ userId: user.id, req }, e, { apiKey: body.apiKey ?? null, publicKey: body.publicKey, accountSid: body.accountSid,
      texmlAppId: body.texmlAppId, connectionId: body.connectionId, verifiedAt: new Date() });
  } catch (error) {
    if (error instanceof ProviderCredentialsUnreadable) return json({ code: "api_key_required", field: "apiKey" }, 422);
    throw error;
  }
  return json({ provider: await providerView(e) });
}
