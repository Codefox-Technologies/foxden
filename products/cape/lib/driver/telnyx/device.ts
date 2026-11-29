import type { CredentialPurpose, DeviceCredential, DeviceCredentials } from "@/lib/driver/types";
import { isNotFound, type TelnyxApi } from "./api";

/**
 * Browser credentials on Telnyx (slice 3, DR §3 G1 option A; PO-4 / SP-2).
 *
 * The browser logs in to Telnyx's WebRTC gateway with a JWT minted for an
 * on-demand **telephony credential** on the "Cape agents" credential
 * connection (`POST /v2/telephony_credentials`, then
 * `POST /v2/telephony_credentials/{id}/token`,
 * https://developers.telnyx.com/docs/voice/webrtc/auth/jwt). Telnyx fixes a
 * token's life at 24 h *or the credential's expiry, whichever is first*, and
 * the TTL is not settable per token — so the credential's `expires_at` is our
 * TTL, and every credential we create has one.
 *
 * One credential per agent session and purpose, found again by its name, so a
 * mint is idempotent: a refresh (or a retried request) extends the same
 * credential instead of creating another, and a new console session gets its
 * own. Credentials past their expiry, tagged ours, are deleted by the
 * worker's background pass (`sweepExpired`, `lib/engine/main.ts`) — nothing on
 * the account accumulates. Reliability A: that sweep used to run
 * inside the mint that created a credential, one delete per expired credential
 * at ~0.12 s each, so the first console open after a quiet spell waited on the
 * backlog, and a shift start had every console sweeping the same list at once
 * past the endpoint's 10 requests/s. A mint now never deletes.
 *
 *  - `call`: the credential the console's softphone logs in with. It lives
 *    `CALL_CREDENTIAL_SECONDS` from the last mint and the console is told to
 *    refresh after `CALL_TTL_SECONDS`, so one failed refresh does not end a shift.
 *  - `preflight`: its own short-lived credential, for registering. Telnyx
 *    asserts no credential identity on the join fetch (inbox 479: `From` /
 *    `FromSipUri` follow the page), so the join does not tell the two apart:
 *    what joins is the token, and both credentials belong to the same
 *    authenticated console session the token was minted to.
 *
 * Why no grant scoping as on Twilio: a credential on this connection can only
 * place calls that the connection *parks* and hands to our agent-join URL
 * (`outbound.call_parking_enabled` + `webhook_api_version: texml`; see
 * `scripts/telnyx-setup.ts`). Our route answers only a verified fetch carrying a
 * live join token minted for this very session, so the credential alone
 * authorises nothing — the join token does (SP-1).
 *
 * That guarantee is only as strong as the connection's settings, so it is
 * checked, not assumed (review E0 B1): before any mint, one
 * `GET /v2/credential_connections/{id}` must show parking on, TeXML, our
 * agent-join URL as the webhook, no foreign failover URL and SIP-URI calling
 * `disabled` (review E1 B1) — or nothing is
 * minted and the worker logs why. A pass is cached for `CONNECTION_CHECK_MS`,
 * so a portal change is noticed within that time; a failure is not cached. Why
 * at mint and not at worker start: a softphone misconfiguration must not stop
 * the worker (inbound calls still reach voicemail), and a start-time check
 * would miss a setting flipped afterwards.
 */
export const CALL_TTL_SECONDS = 3600;
export const CALL_CREDENTIAL_SECONDS = 2 * 3600;
export const PREFLIGHT_TTL_SECONDS = 120;
export const CREDENTIAL_TAG = "cape-agent";
const SESSION = /^ses_[A-Za-z0-9]{16}$/;
/** Stage 5e: a lead's `monitor` credential is minted to their monitor session, never an agent session. */
const MONITOR = /^mon_[A-Za-z0-9]{16}$/;
const SWEEP_LIMIT = 20;
/** One delete per 250 ms (4/s) leaves most of `telephony_credentials`' 10/s to the consoles' mints. */
export const CREDENTIAL_SWEEP_PACE_MS = 250;
const LIST_MAX_PAGES = 20;
export const CONNECTION_CHECK_MS = 10 * 60_000;

/** The one URL the credential connection may fetch TeXML from (`scripts/telnyx-setup.ts` sets it). */
export const agentJoinUrl = (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}/api/voice/telnyx/agent-join`;

interface Connection { webhook_event_url?: string | null; webhook_event_failover_url?: string | null; webhook_api_version?: string | null;
  sip_uri_calling_preference?: string | null; outbound?: { call_parking_enabled?: boolean | null; outbound_voice_profile_id?: string | null } | null }

/** Every reason the connection would let a credential do more than reach our agent-join route; empty = safe. */
export function connectionProblems(c: Connection, joinUrl: string): string[] {
  const problems: string[] = [];
  if (c.outbound?.call_parking_enabled !== true) problems.push("call_parking_disabled");
  if (c.webhook_api_version !== "texml") problems.push("webhook_api_version_not_texml");
  if (c.webhook_event_url !== joinUrl) problems.push("webhook_event_url_not_ours");
  if (c.webhook_event_failover_url && c.webhook_event_failover_url !== joinUrl) problems.push("webhook_failover_url_not_ours");
  // Review E1 B1: no SIP-URI calls into the connection ("disabled" | "unrestricted" | "internal"; unset is not "disabled").
  if (c.sip_uri_calling_preference !== "disabled") problems.push("sip_uri_calling_not_disabled");
  return problems;
}

interface Credential { id: string; name?: string; sip_username?: string; expired?: boolean; expires_at?: string | null; resource_id?: string }

export const credentialName = (purpose: CredentialPurpose, agentSessionId: string) => `cape-${purpose}-${agentSessionId}`;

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

  /**
   * Every page (review E1 C3). This is the v2 API, not TeXML: `page[size]` is
   * 1–250 (default 50) and `meta.total_pages` says when to stop — there is no
   * 20 cap here. Bounded, so a runaway listing cannot hold a mint.
   */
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
      catch (error) { if (!isNotFound(error)) throw error; } // already gone: another instance's pass, or Telnyx's own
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
      // Stage 5e: a lead's monitor credential lives like a console's (one monitoring is one monitor session); the same
      // connection, the same parking — it authorises nothing but its join token does (SP-1).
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
