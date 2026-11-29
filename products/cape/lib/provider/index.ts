import type { Env } from "@/lib/config/env";
import { currentProvider, envManagesTelnyx, providerTelnyx, readProviderRow } from "@/lib/config/provider";
import { savedApiKey } from "./account";
import { telnyxApi, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { pollNumberOrders } from "./telnyx/orders";
import { telnyxLegBill, type LegBill } from "@/lib/outbound/billing";

/**
 * Settings → Provider's entry point (stage 6; plan 05 Part B) — the one place
 * outside `lib/provider/telnyx/` that reaches the Telnyx driver for account
 * setup, and likewise for Twilio's
 * (`./twilio/`). Telnyx has the whole in-app setup; Twilio's account stays
 * configured by the environment, and what is done here is pointing its
 * numbers at Cape, giving them the outage Bin (`./twilio/fallback.ts`) and
 * checking the rest (`./twilio/health.ts`). A route for
 * the other driver answers `409 driver_setup_unsupported`.
 */
export { adoptResource, clientFor, numberTargets, providerView, saveProviderAccount, savedApiKey, type ProviderView } from "./account";
export { providerHealth, type Health, type HealthRow } from "./telnyx/health";
export { checkResources, createResource, raiseDailyLimit, repairResource, RepairRefused, RESOURCE_KEYS, type ResourceCheck, type ResourceKey } from "./telnyx/resources";
export { telnyxInventory, verifyTelnyxAccount, type ConnectRefusal, type Inventory } from "./telnyx/connect";
export { attachNumber, MISSION_CONTROL_NUMBERS_URL, placeOrder, quoteNumber, readAccountNumber, searchNumbers, type AccountNumber } from "./telnyx/numbers";
export { listOrders, recordOrder } from "./telnyx/orders";
export { capeWebhooks, fallbackOf, listTwilioNumbers, pointedHere, pointTwilioNumber, readTwilioNumber, targetOf, twilioRefusal, twilioSetupClient, type TwilioNumber } from "./twilio/numbers";
export { twilioHealth, type TwilioHealth } from "./twilio/health";
export { applyTwilioFallback, fallbackUrlProblem, readTwilioFallback, saveTwilioFallback, type FallbackApplied } from "./twilio/fallback";
export { AttachNotApplied } from "./not-applied";

/** A setup route built for one driver, on an instance running another. */
export const setupUnsupported = (e: Env, driver: "telnyx" | "twilio" = "telnyx") => e.CAPE_VOICE_DRIVER !== driver
  ? Response.json({ code: "driver_setup_unsupported", driver: e.CAPE_VOICE_DRIVER }, { status: 409, headers: { "cache-control": "no-store" } }) : null;

/** A REST client for setup work: a longer timeout than the engine's (a page of 250 numbers), the test seam honoured. */
export const setupApi = (e: Env, apiKey: string): TelnyxApi => telnyxApi({ apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 10_000 });

/**
 * Stage 6 B4: the account as a setup client even before its app and connection are chosen — the environment's, or
 * the saved key with the saved ids (either may be null). Refuses when there is no key, or the saved one no longer opens.
 */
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

/** The account this instance uses now (the environment's or the saved one) as a setup client, or why there is none. */
export async function activeSetupApi(e: Env): Promise<{ api: TelnyxApi; accountSid: string; publicKey: string; texmlAppId: string; connectionId: string } | { refused: Response }> {
  const config = await currentProvider(e);
  if (!config.credentials || !config.accountSid) return { refused: Response.json({ code: "provider_not_connected" }, { status: 409, headers: { "cache-control": "no-store" } }) };
  const { apiKey, publicKey, texmlAppId, connectionId } = config.credentials;
  return { api: setupApi(e, apiKey), accountSid: config.accountSid, publicKey, texmlAppId, connectionId };
}

/**
 * Stage 6 B3: the engine's number-order pass, on the account the worker bound at
 * boot; null where there is none (another driver, or no complete Telnyx account).
 */
export function numberOrderPass(e: Env): ((stopped: () => boolean) => Promise<unknown>) | null {
  const { credentials } = providerTelnyx(e);
  if (e.CAPE_VOICE_DRIVER !== "telnyx" || !credentials) return null;
  const api = setupApi(e, credentials.apiKey);
  return stopped => pollNumberOrders(api, credentials.texmlAppId, { stopped });
}

/**
 * Plan 03 P4: the engine's bill reads (`lib/executor/reservations.ts` `settleReservations`) on the account the worker
 * bound at boot — one leg's Telnyx detail records, paced a second and a half apart (the endpoint answers 429 after a
 * handful of quick reads). Null where Cape cannot read bills (another driver, no complete Telnyx account).
 */
export function billReads(e: Env): ((callControlId: string) => Promise<LegBill>) | null {
  const { credentials } = providerTelnyx(e);
  if (e.CAPE_VOICE_DRIVER !== "telnyx" || !credentials) return null;
  const api = setupApi(e, credentials.apiKey);
  const pace = () => new Promise<void>(resolve => setTimeout(resolve, 1500));
  return id => telnyxLegBill((path, query) => api.get(path, query), id, pace);
}
