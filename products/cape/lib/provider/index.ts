import type { Env } from "@/lib/config/env";
import { currentProvider, envManagesTelnyx, providerTelnyx, readProviderRow } from "@/lib/config/provider";
import { savedApiKey } from "./account";
import { telnyxApi, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { pollNumberOrders } from "./telnyx/orders";
import { telnyxLegBill, type LegBill } from "@/lib/outbound/billing";

export { adoptResource, clientFor, numberTargets, providerView, saveProviderAccount, savedApiKey } from "./account";
export { providerHealth, type Health } from "./telnyx/health";
export { checkResources, createResource, raiseDailyLimit, repairResource, RepairRefused, RESOURCE_KEYS, type ResourceKey } from "./telnyx/resources";
export { telnyxInventory, verifyTelnyxAccount } from "./telnyx/connect";
export { attachNumber, placeOrder, quoteNumber, readAccountNumber, searchNumbers, type AccountNumber } from "./telnyx/numbers";
export { listOrders, recordOrder } from "./telnyx/orders";
export { capeWebhooks, fallbackOf, listTwilioNumbers, pointedHere, pointTwilioNumber, readTwilioNumber, targetOf, twilioRefusal, twilioSetupClient } from "./twilio/numbers";
export { twilioHealth, type TwilioHealth } from "./twilio/health";
export { applyTwilioFallback, fallbackUrlProblem, readTwilioFallback, saveTwilioFallback } from "./twilio/fallback";
export { AttachNotApplied } from "./not-applied";

export const setupUnsupported = (e: Env, driver: "telnyx" | "twilio" = "telnyx") => e.CAPE_VOICE_DRIVER !== driver
  ? Response.json({ code: "driver_setup_unsupported", driver: e.CAPE_VOICE_DRIVER }, { status: 409, headers: { "cache-control": "no-store" } }) : null;

export const setupApi = (e: Env, apiKey: string): TelnyxApi => telnyxApi({ apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 10_000 });

export async function accountSetupApi(e: Env): Promise<{ api: TelnyxApi; source: "env" | "db"; accountSid: string; publicKey: string; appId: string | null;
  connectionId: string | null } | { refused: Response }> {
  const refused = (code: string) => ({ refused: Response.json({ code }, { status: 409, headers: { "cache-control": "no-store" } }) });
  if (envManagesTelnyx(e)) {
    if (!e.TELNYX_API_KEY || !e.TELNYX_ACCOUNT_SID || !e.TELNYX_PUBLIC_KEY) return refused("provider_not_connected");
    return { api: setupApi(e, e.TELNYX_API_KEY), source: "env", accountSid: e.TELNYX_ACCOUNT_SID, publicKey: e.TELNYX_PUBLIC_KEY,
      appId: e.TELNYX_TEXML_APP_ID ?? null, connectionId: e.TELNYX_CONNECTION_ID ?? null };
  }
  const row = await readProviderRow();
  if (!row) return refused("provider_not_connected");
  const key = await savedApiKey(e);
  if (!key) return refused("provider_credentials_unreadable");
  return { api: setupApi(e, key), source: "db", accountSid: row.accountSid, publicKey: row.publicKey, appId: row.texmlAppId, connectionId: row.connectionId };
}

export async function activeSetupApi(e: Env): Promise<{ api: TelnyxApi; accountSid: string; publicKey: string; texmlAppId: string; connectionId: string } | { refused: Response }> {
  const config = await currentProvider(e);
  if (!config.credentials || !config.accountSid) return { refused: Response.json({ code: "provider_not_connected" }, { status: 409, headers: { "cache-control": "no-store" } }) };
  const { apiKey, publicKey, texmlAppId, connectionId } = config.credentials;
  return { api: setupApi(e, apiKey), accountSid: config.accountSid, publicKey, texmlAppId, connectionId };
}

export function numberOrderPass(e: Env): ((stopped: () => boolean) => Promise<unknown>) | null {
  const { credentials } = providerTelnyx(e);
  if (e.CAPE_VOICE_DRIVER !== "telnyx" || !credentials) return null;
  const api = setupApi(e, credentials.apiKey);
  return stopped => pollNumberOrders(api, credentials.texmlAppId, { stopped });
}

/**
 * Paced a second and a half apart: the endpoint answers 429 after a handful of quick reads. Null where Cape cannot
 * read bills.
 */
export function billReads(e: Env): ((callControlId: string) => Promise<LegBill>) | null {
  const { credentials } = providerTelnyx(e);
  if (e.CAPE_VOICE_DRIVER !== "telnyx" || !credentials) return null;
  const api = setupApi(e, credentials.apiKey);
  const pace = () => new Promise<void>(resolve => setTimeout(resolve, 1500));
  return id => telnyxLegBill((path, query) => api.get(path, query), id, pace);
}
