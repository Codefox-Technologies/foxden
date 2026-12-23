import { ed25519PublicKey } from "@/lib/driver/ed25519";
import { agentJoinUrl } from "@/lib/driver/telnyx/device";
import { TelnyxApiError, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { desiredApp } from "./plan";

/**
 * Reads only. The public key is shown only in Mission Control, so its shape is all Cape can check before a signed
 * webhook arrives. Sequential on purpose: Telnyx's rate limits are small.
 */
const ACCOUNT_SID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type ConnectRefusal =
  | { code: "public_key_shape"; field: "publicKey" }
  | { code: "account_sid_shape"; field: "accountSid" }
  | { code: "api_key_refused"; field: "apiKey"; status: number }
  | { code: "account_not_found"; field: "accountSid"; status: number }
  | { code: "telnyx_unavailable"; status: number | null };

/**
 * Null when the key cannot read the balance: a key whose Telnyx role has no billing rights gets a 403, yet places
 * calls.
 */
export interface Balance { amount: string | null; currency: string | null; availableCredit: string | null }

/** Shape first (no request is sent for a malformed value), then the key, then the account under it. */
export async function verifyTelnyxAccount(api: TelnyxApi, input: { publicKey: string; accountSid: string }):
  Promise<{ ok: true; balance: Balance } | { ok: false; refusal: ConnectRefusal }> {
  if (!ed25519PublicKey(input.publicKey)) return { ok: false, refusal: { code: "public_key_shape", field: "publicKey" } };
  if (!ACCOUNT_SID_SHAPE.test(input.accountSid)) return { ok: false, refusal: { code: "account_sid_shape", field: "accountSid" } };
  let balance: Balance;
  try {
    const { data } = await api.get<{ data: { balance?: string; currency?: string; available_credit?: string | null } }>("/v2/balance");
    balance = { amount: String(data.balance ?? "0"), currency: String(data.currency ?? "USD"), availableCredit: data.available_credit ?? null };
  } catch (error) {
    const status = error instanceof TelnyxApiError ? error.status : null;
    if (status === 403) {
      // The key works but may not read billing: prove it on what Cape does use, the outbound voice profiles.
      try { await api.get("/v2/outbound_voice_profiles", { "page[size]": "1" }); }
      catch (again) {
        const s = again instanceof TelnyxApiError ? again.status : null;
        if (s === 401 || s === 403) return { ok: false, refusal: { code: "api_key_refused", field: "apiKey", status: s } };
        return { ok: false, refusal: { code: "telnyx_unavailable", status: s } };
      }
      balance = { amount: null, currency: null, availableCredit: null };
    } else if (status === 401) return { ok: false, refusal: { code: "api_key_refused", field: "apiKey", status } };
    else return { ok: false, refusal: { code: "telnyx_unavailable", status } };
  }
  try { await api.get(`/v2/texml/Accounts/${encodeURIComponent(input.accountSid)}/Calls`, { PageSize: "1" }); }
  catch (error) {
    const status = error instanceof TelnyxApiError ? error.status : null;
    if (status !== null && status >= 400 && status < 500 && status !== 429) return { ok: false, refusal: { code: "account_not_found", field: "accountSid", status } };
    return { ok: false, refusal: { code: "telnyx_unavailable", status } };
  }
  return { ok: true, balance };
}

interface InventoryApp { id: string; name: string; voiceUrl: string | null; fallbackUrl: string | null; outboundProfileId: string | null;
  matchesInstance: boolean }
interface InventoryConnection { id: string; name: string; webhookUrl: string | null; matchesInstance: boolean }
interface InventoryProfile { id: string; name: string; enabled: boolean; countries: string[]; dailyLimit: string | null; concurrentLimit: number | null }
interface InventoryNumber { id: string; e164: string; connectionId: string | null; connectionName: string | null; status: string | null }
export interface Inventory { apps: InventoryApp[]; connections: InventoryConnection[]; profiles: InventoryProfile[]; numbers: InventoryNumber[];
  truncated: string[] }

const PAGE = { "page[size]": "250" };
type Page<T> = { data: T[]; meta?: { total_pages?: number } };

export async function telnyxInventory(api: TelnyxApi, baseUrl: string): Promise<Inventory> {
  const truncated: string[] = [];
  const list = async <T>(path: string, name: string): Promise<T[]> => {
    const page = await api.get<Page<T>>(path, PAGE);
    if ((page.meta?.total_pages ?? 1) > 1) truncated.push(name);
    return page.data ?? [];
  };
  const want = desiredApp(baseUrl, undefined), joinUrl = agentJoinUrl(baseUrl);
  const apps = (await list<Record<string, unknown>>("/v2/texml_applications", "apps")).map(a => ({ id: String(a.id), name: String(a.friendly_name ?? ""),
    voiceUrl: typeof a.voice_url === "string" ? a.voice_url : null, fallbackUrl: typeof a.voice_fallback_url === "string" ? a.voice_fallback_url : null,
    outboundProfileId: ((a.outbound as Record<string, unknown> | null | undefined)?.outbound_voice_profile_id as string | null | undefined) ?? null,
    matchesInstance: a.voice_url === want.voice_url }));
  const connections = (await list<Record<string, unknown>>("/v2/credential_connections", "connections")).map(c => ({ id: String(c.id),
    name: String(c.connection_name ?? ""), webhookUrl: typeof c.webhook_event_url === "string" ? c.webhook_event_url : null,
    matchesInstance: c.webhook_event_url === joinUrl }));
  const profiles = (await list<Record<string, unknown>>("/v2/outbound_voice_profiles", "profiles")).map(p => ({ id: String(p.id), name: String(p.name ?? ""),
    enabled: p.enabled !== false, countries: Array.isArray(p.whitelisted_destinations) ? p.whitelisted_destinations.map(String) : [],
    dailyLimit: p.daily_spend_limit_enabled && p.daily_spend_limit ? String(p.daily_spend_limit) : null,
    concurrentLimit: typeof p.concurrent_call_limit === "number" ? p.concurrent_call_limit : null }));
  const numbers = (await list<Record<string, unknown>>("/v2/phone_numbers", "numbers")).map(n => ({ id: String(n.id), e164: String(n.phone_number),
    connectionId: n.connection_id ? String(n.connection_id) : null, connectionName: n.connection_name ? String(n.connection_name) : null,
    status: n.status ? String(n.status) : null }));
  return { apps, connections, profiles, numbers, truncated };
}

export const isAccountId = (id: string) => ACCOUNT_SID_SHAPE.test(id);

/** The profile identifies the key holder, who might be an organisation member.
 * It supplies a candidate only. Always verify access through the TeXML Calls API. */
export async function profileAccount(api: TelnyxApi): Promise<string | null> {
  try {
    const { data } = await api.get<{ data: { user_id?: string } }>("/v2/user_profile");
    const id = data?.user_id?.toLowerCase();
    return id && isAccountId(id) ? id : null;
  } catch (error) {
    if (error instanceof TelnyxApiError && error.status === 401) throw error;
    return null;
  }
}
