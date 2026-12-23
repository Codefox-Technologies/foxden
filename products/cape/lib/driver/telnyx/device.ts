import type { CredentialPurpose, DeviceCredential, DeviceCredentials } from "@/lib/driver/types";
import { isNotFound, type TelnyxApi } from "./api";

/**
 * Browser credentials on Telnyx: a JWT for an on-demand telephony credential. A token's life cannot be set, only the credential's `expires_at`, so
 * every credential we create has one. One credential per agent session and purpose, found again by its name, so a mint is idempotent. A mint never
 * deletes: the worker's background pass does (`sweepExpired`).
 * The credential alone authorises nothing: its connection only parks calls and hands them to our agent-join URL, which needs a live join token.
 * That depends on the connection's settings, so they are checked before any mint, or nothing is minted. A pass is cached for
 * `CONNECTION_CHECK_MS`, a failure is not. Checked at mint and not at worker start: a softphone fault must not stop inbound calls reaching voicemail.
 */
const CALL_TTL_SECONDS = 3600;
const CALL_CREDENTIAL_SECONDS = 2 * 3600;
const PREFLIGHT_TTL_SECONDS = 120;
export const CREDENTIAL_TAG = "cape-agent";
const SESSION = /^ses_[A-Za-z0-9]{16}$/;
/** A lead's `monitor` credential is minted to their monitor session, never an agent session. */
const MONITOR = /^mon_[A-Za-z0-9]{16}$/;
const SWEEP_LIMIT = 20;
/** One delete per 250 ms (4/s) leaves most of `telephony_credentials`' 10/s to the consoles' mints. */
export const CREDENTIAL_SWEEP_PACE_MS = 250;
const LIST_MAX_PAGES = 20;
const CONNECTION_CHECK_MS = 10 * 60_000;

export const agentJoinUrl = (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}/api/voice/telnyx/agent-join`;

interface Connection { webhook_event_url?: string | null; webhook_event_failover_url?: string | null; webhook_api_version?: string | null;
  sip_uri_calling_preference?: string | null; outbound?: { call_parking_enabled?: boolean | null; outbound_voice_profile_id?: string | null } | null }

function connectionProblems(c: Connection, joinUrl: string): string[] {
  const problems: string[] = [];
  if (c.outbound?.call_parking_enabled !== true) problems.push("call_parking_disabled");
  if (c.webhook_api_version !== "texml") problems.push("webhook_api_version_not_texml");
  if (c.webhook_event_url !== joinUrl) problems.push("webhook_event_url_not_ours");
  if (c.webhook_event_failover_url && c.webhook_event_failover_url !== joinUrl) problems.push("webhook_failover_url_not_ours");
  // No SIP-URI calls into the connection ("disabled" 
  //  "unrestricted" 
  //  "internal"; unset is not "disabled").
  if (c.sip_uri_calling_preference !== "disabled") problems.push("sip_uri_calling_not_disabled");
  return problems;
}

interface Credential { id: string; name?: string; sip_username?: string; expired?: boolean; expires_at?: string | null; resource_id?: string }

const credentialName = (purpose: CredentialPurpose, agentSessionId: string) => `cape-${purpose}-${agentSessionId}`;

export function telnyxDeviceCredentials(api: TelnyxApi, connectionId: string, joinUrl: string, now: () => number = Date.now)
  : DeviceCredentials & { sweepExpired: NonNullable<DeviceCredentials["sweepExpired"]> } {
  const resource = `connection:${connectionId}`;
  let checkedUntil = 0;
  async function assertConnectionSafe(): Promise<void> {
    if (checkedUntil > now()) return;
    const { data } = await api.get<{ data: Connection }>(`/v2/credential_connections/${encodeURIComponent(connectionId)}`);
    const problems = connectionProblems(data ?? {}, joinUrl);
    if (problems.length) {
      console.error(`[cape] refusing to mint Telnyx browser credentials: credential connection ${connectionId} is not safe (${problems.join(", ")}). Run scripts/telnyx-setup.ts --apply.`);
      throw new Error(`telnyx_connection_unsafe:${problems.join(",")}`);
    }
    if (data.outbound?.outbound_voice_profile_id)
      console.warn(`[cape] Telnyx credential connection ${connectionId} has an outbound voice profile; parking is what keeps browser credentials off the PSTN.`);
    checkedUntil = now() + CONNECTION_CHECK_MS;
  }
  const live = (c: Credential) => c.expired !== true && (!c.expires_at || Date.parse(c.expires_at) > now());

  /** Every page. `page[size]` is 1–250 here (not TeXML's 20). Bounded, so a runaway listing cannot hold a mint. */
  async function list(filter: Record<string, string>): Promise<Credential[]> {
    const out: Credential[] = [];
    for (let page = 1; page <= LIST_MAX_PAGES; page++) {
      const query: Record<string, string> = { "page[size]": "50", "page[number]": String(page) };
      for (const [k, v] of Object.entries(filter)) query[`filter[${k}]`] = v;
      const res = await api.get<{ data: Credential[]; meta?: { total_pages?: number } }>("/v2/telephony_credentials", query);
      out.push(...(res.data ?? []));
      if (!res.data?.length || page >= (res.meta?.total_pages ?? 1)) break;
    }
    return out;
  }

  /** At most `SWEEP_LIMIT` deletes a pass, one per `CREDENTIAL_SWEEP_PACE_MS`, stopping between them when told to. */
  async function sweepExpired(opts: { stopped?: () => boolean } = {}): Promise<number> {
    let deleted = 0;
    // Listed in full before anything is deleted: a delete shifts later credentials onto earlier pages.
    for (const c of await list({ tag: CREDENTIAL_TAG, resource_id: resource })) {
      if (deleted >= SWEEP_LIMIT || opts.stopped?.()) break;
      if (live(c) || !c.name?.startsWith("cape-")) continue;
      if (deleted) await new Promise(resolve => setTimeout(resolve, CREDENTIAL_SWEEP_PACE_MS));
      try { await api.delete(`/v2/telephony_credentials/${encodeURIComponent(c.id)}`); }
      catch (error) { if (!isNotFound(error)) throw error; } // Already gone: another instance's pass, or Telnyx's own.
      deleted++;
    }
    return deleted;
  }

  return {
    canMint: () => true,
    async mint({ agentSessionId, purpose }) {
      if (!(purpose === "monitor" ? MONITOR : SESSION).test(agentSessionId)) throw new Error("invalid_agent_session");
      await assertConnectionSafe();
      const name = credentialName(purpose, agentSessionId);
      // The same connection and the same parking as a console's: it authorises nothing but its join token does.
      const long = purpose === "call" || purpose === "monitor";
      const ttl = long ? CALL_TTL_SECONDS : PREFLIGHT_TTL_SECONDS;
      const expiresAt = new Date(now() + (long ? CALL_CREDENTIAL_SECONDS : PREFLIGHT_TTL_SECONDS) * 1000).toISOString();
      const existing = (await list({ name, resource_id: resource })).find(c => c.name === name && c.resource_id === resource && live(c));
      let credential: Credential;
      if (existing) {
        credential = (await api.patchJson<{ data: Credential }>(`/v2/telephony_credentials/${encodeURIComponent(existing.id)}`,
          { expires_at: expiresAt })).data;
      } else {
        // A 429 applied nothing, and a credential charges nothing: waited out like a read (`./api.ts`).
        credential = (await api.postJson<{ data: Credential }>("/v2/telephony_credentials",
          { connection_id: connectionId, name, tag: CREDENTIAL_TAG, expires_at: expiresAt }, { retry: true })).data;
      }
      if (!credential?.id || !credential.sip_username) throw new Error("telnyx_credential_malformed");
      const token = (await api.postText(`/v2/telephony_credentials/${encodeURIComponent(credential.id)}/token`, { retry: true })).trim();
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("telnyx_token_malformed");
      const result: DeviceCredential = { driver: "telnyx", token, expiresAt, identity: credential.sip_username, ttlSeconds: ttl, edge: null };
      return result;
    },
    sweepExpired,
  };
}
