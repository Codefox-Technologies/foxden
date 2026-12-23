import { checkAccount, setupEnv } from "@/lib/provider/account";
import { json, readBody, requireRole } from "@/lib/admin/http";
import { env } from "@/lib/config/env";
import { envManagesTelnyx, ProviderCredentialsUnreadable } from "@/lib/config/provider";
import { providerView, saveProviderAccount, savedApiKey, setupApi, setupUnsupported } from "@/lib/provider";
import { saveBody } from "./schema";

export const dynamic = "force-dynamic";

/** Never the key. */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  return json({ provider: await providerView(setupEnv(env(), req)) });
}

/**
 * Refused while the environment holds any `TELNYX_*`: it is then the source, and the two are never merged. Verified against
 * Telnyx again here; writes nothing to Telnyx. The engine binds at boot, so the answer says the change is pending.
 */
export async function PUT(req: Request) {
  const user = await requireRole(req, "admin", true);
  if (user instanceof Response) return user;
  const e = setupEnv(env(), req);
  const unsupported = setupUnsupported(e);
  if (unsupported) return unsupported;
  if (envManagesTelnyx(e)) return json({ code: "provider_env_managed" }, 409);
  const body = await readBody(req, saveBody);
  if (body instanceof Response) return body;
  const apiKey = body.apiKey ?? await savedApiKey(e);
  if (apiKey === null) return json({ code: "api_key_required", field: "apiKey" }, 422);
  const api = setupApi(e, apiKey);
  const checked = await checkAccount(e, api, body);
  if (checked.refused) return checked.refused;
  const { inventory, accountSid, existing } = checked;
  // A recheck keeps a previously chosen resource on this account. Never
  // select an arbitrary application or attach to another server's URL.
  function choose(list: Array<{ id: string; matchesInstance: boolean }>, saved?: string | null) {
    if (existing?.accountSid === accountSid && list.some(item => item.id === saved)) return saved ?? null;
    const matches = list.filter(item => item.matchesInstance);
    return matches.length === 1 ? matches[0].id : null;
  }
  const texmlAppId = body.texmlAppId === undefined ? choose(inventory.apps, existing?.texmlAppId) : body.texmlAppId;
  const connectionId = body.connectionId === undefined ? choose(inventory.connections, existing?.connectionId) : body.connectionId;
  if (env().CAPE_VOICE_DRIVER === "telnyx" && existing?.connectionId && existing.texmlAppId && (!texmlAppId || !connectionId))
    return json({ code: "live_account_incomplete" }, 409);
  if (texmlAppId !== null && !inventory.apps.some(a => a.id === texmlAppId)) return json({ code: "app_not_on_account", field: "texmlAppId" }, 422);
  if (connectionId !== null && !inventory.connections.some(c => c.id === connectionId)) return json({ code: "connection_not_on_account", field: "connectionId" }, 422);
  try {
    await saveProviderAccount({ userId: user.id, req }, e, { apiKey: body.apiKey ?? null, publicKey: body.publicKey, accountSid,
      texmlAppId, connectionId, verifiedAt: new Date() });
  } catch (error) {
    if (error instanceof ProviderCredentialsUnreadable) return json({ code: "api_key_required", field: "apiKey" }, 422);
    throw error;
  }
  return json({ provider: await providerView(e) });
}
