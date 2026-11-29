import { createHash } from "node:crypto";
import { HOLD_MEDIA_AUDIO, HOLD_MEDIA_DOCUMENT, holdAudioWav, holdMediaDocument, telnyxMediaUrl } from "@/lib/driver/telnyx/hold-audio";
import { fallbackDocument, hangupDocument } from "@/lib/driver/telnyx/fallback";
import { voiceUrl } from "@/lib/driver/paths";
import type { OutboundProfileBounds } from "@/lib/outbound/provider-profile";

/**
 * What an instance's Telnyx side should be, decided read-only (stage 6 B0:
 * lifted out of `scripts/telnyx-setup.ts`, which is now a thin CLI over this
 * and `./apply.ts`; Settings → Provider reads the same planners). Nothing here
 * talks to Telnyx: each function takes what was read and says what to send,
 * or that nothing needs sending.
 */

/**
 * Slice 3 (G1 option A): the "Cape agents" credential connection parks every
 * call its credentials place and fetches TeXML for it from our agent-join URL.
 * `webhook_api_version: "texml"` "can only be set when the outbound object
 * parameter call_parking_enabled is included and set to true" (OpenAPI
 * `CredentialConnection`), so both go in one PATCH.
 */
export function desiredAgentConnection(baseUrl: string) {
  return { webhook_event_url: `${baseUrl.replace(/\/$/, "")}/api/voice/telnyx/agent-join`, webhook_api_version: "texml", call_parking_enabled: true,
    sip_uri_calling_preference: "disabled" };
}

export type AgentConnection = { webhook_event_url?: string | null; webhook_api_version?: string; sip_uri_calling_preference?: string | null; outbound?: Record<string, unknown> };

/**
 * The credential connection PATCH `--apply` sends, or null when nothing drifted.
 * Review E1 B1 adds `sip_uri_calling_preference: "disabled"` (top-level on
 * `UpdateCredentialConnectionRequest`; "disabled" | "unrestricted" | "internal"):
 * no outside SIP-URI call reaches the connection. The whole current `outbound`
 * object goes back with parking switched on, so nothing else in it can be reset.
 */
export function planAgentConnectionPatch(conn: AgentConnection, baseUrl: string): Record<string, unknown> | null {
  const want = desiredAgentConnection(baseUrl);
  const same = conn.webhook_event_url === want.webhook_event_url && conn.webhook_api_version === want.webhook_api_version
    && conn.outbound?.call_parking_enabled === true && conn.sip_uri_calling_preference === want.sip_uri_calling_preference;
  if (same) return null;
  return { webhook_event_url: want.webhook_event_url, webhook_api_version: want.webhook_api_version,
    sip_uri_calling_preference: want.sip_uri_calling_preference, outbound: { ...(conn.outbound ?? {}), call_parking_enabled: true } };
}

export function desiredApp(baseUrl: string, fallbackUrl: string | undefined) {
  const base = baseUrl.replace(/\/$/, "");
  return { voice_url: `${base}/api/voice/telnyx/incoming`, voice_method: "post", status_callback: voiceUrl(base, "call-status", "telnyx"),
    status_callback_method: "post", ...(fallbackUrl ? { voice_fallback_url: fallbackUrl } : {}) };
}

/**
 * What `--apply` sends, decided before anything is written (DY C1): nothing at
 * all after a failed check, and a PATCH that carries the app's current
 * `voice_fallback_url` back when it is not the thing being changed.
 */
export function planApply(failed: string[], app: Record<string, unknown>, drift: Record<string, unknown>):
  { refused: string } | { patch: Record<string, unknown> | null } {
  if (failed.length) return { refused: `a check FAILed (${failed.join(", ")}). Fix it and re-run; nothing was changed` };
  if (!Object.keys(drift).length) return { patch: null };
  // friendly_name and voice_url are required on every PATCH.
  return { patch: { friendly_name: app.friendly_name, voice_url: drift.voice_url ?? app.voice_url,
    ...(app.voice_fallback_url ? { voice_fallback_url: app.voice_fallback_url } : {}), ...drift } };
}

/**
 * Slice 6: the outbound voice profile `--apply` creates when the TeXML app has
 * none (OpenAPI `CreateOutboundVoiceProfileRequest`, fetched). It
 * exists for one thing (an admin-allowlisted external transfer, and outbound
 * calls), so it is as narrow as Telnyx lets it be, each bound a backstop
 * beneath Cape's own (`lib/engine/external-transfer.ts`: allowlist, live legs,
 * 50 a day, a 1–120 min cap per destination). Its bounds are the install's
 * (`lib/outbound/provider-profile.ts`; 0099: set in Settings → Calling, the
 * defaults below until someone saves others):
 *  - `whitelisted_destinations`: nothing else can be dialled at all (default
 *    US, ZA, AE and GB);
 *  - `concurrent_call_limit` = the ledger's profile live-leg cap (default 3);
 *  - `daily_spend_limit`, enforced: "the maximum amount of usage charges … in a
 *    day before disallowing new calls" (default USD 25, D11). Cape's own caps
 *    (`lib/executor/reservations.ts`) refuse first; this is the backstop;
 *  - `max_destination_rate` per minute: refuses premium-rate destinations
 *    inside the allowed countries, and bounds an unrated one (default USD 0.50).
 */
export const OUTBOUND_PROFILE_NAME = "Cape transfers";
/** The profile Cape wants, from the install's bounds (0081: the ledger and Settings → Calling read the same facts). */
export function desiredOutboundProfile(bounds: OutboundProfileBounds) {
  return { name: OUTBOUND_PROFILE_NAME, traffic_type: "conversational", service_plan: "global", usage_payment_method: "rate-deck", enabled: true,
    whitelisted_destinations: [...bounds.countries], concurrent_call_limit: bounds.concurrentCalls, daily_spend_limit: bounds.dailySpendLimitUsd.toFixed(2),
    daily_spend_limit_enabled: true, max_destination_rate: bounds.maxDestinationRate, tags: ["cape"] };
}

export type OutboundProfile = { id: string; name?: string; enabled?: boolean; whitelisted_destinations?: string[]; concurrent_call_limit?: number | null;
  daily_spend_limit?: string | null; daily_spend_limit_enabled?: boolean; max_destination_rate?: number | null; connections_count?: number };

/**
 * What a profile is, against the install's bounds (`desiredOutboundProfile`). Review
 * E7 B1: a bound being *present* is not enough — it must be *narrow*:
 *  - `blocking`: it cannot dial what Cape needs (disabled, an allowed country missing).
 *    A transfer then fails with a 4xx and the caller comes back: no money moves;
 *  - `wide`: any country outside the allowed set (a wildcard included), and each limit
 *    absent, not enforced, or above the install's bounds. A value that cannot be
 *    read is not proven narrow, so it is wide.
 * A profile with anything `wide` is never `ok`.
 */
export function outboundProfileProblems(p: OutboundProfile, bounds: OutboundProfileBounds): { blocking: string[]; wide: string[] } {
  const want = desiredOutboundProfile(bounds), blocking: string[] = [], wide: string[] = [];
  if (p.enabled === false) blocking.push("disabled");
  const listed = p.whitelisted_destinations;
  for (const country of want.whitelisted_destinations) if (!(listed ?? []).includes(country)) blocking.push(`${country} not in whitelisted_destinations`);
  const extra = (listed ?? []).filter(c => !want.whitelisted_destinations.includes(c));
  if (!Array.isArray(listed)) wide.push("whitelisted_destinations unknown");
  else if (extra.length) wide.push(`whitelisted_destinations has ${extra.join(", ")} (Cape's bound: ${want.whitelisted_destinations.join(", ")})`);
  const calls = p.concurrent_call_limit;
  if (calls == null || !Number.isFinite(calls)) wide.push("no concurrent_call_limit");
  else if (calls > want.concurrent_call_limit) wide.push(`concurrent_call_limit ${calls} > ${want.concurrent_call_limit}`);
  const daily = Number(p.daily_spend_limit);
  if (!p.daily_spend_limit_enabled || !p.daily_spend_limit || !Number.isFinite(daily)) wide.push("no daily spend limit");
  else if (daily > Number(want.daily_spend_limit)) wide.push(`daily_spend_limit ${p.daily_spend_limit} > ${want.daily_spend_limit}`);
  const rate = p.max_destination_rate;
  if (rate == null || !Number.isFinite(rate)) wide.push("no max_destination_rate");
  else if (rate > want.max_destination_rate) wide.push(`max_destination_rate ${rate} > ${want.max_destination_rate}`);
  return { blocking, wide };
}

/**
 * 0099: the `PATCH /v2/outbound_voice_profiles/{id}` body (OpenAPI `UpdateOutboundVoiceProfileRequest`; `name` is
 * required) that makes Cape's OWN profile carry exactly the install's bounds, or null when it already does. Both ways:
 * a bound wider than the setting is narrowed, one narrower is raised to it, a country added or removed in Settings is
 * added or removed here, because the admin chose those bounds (Settings → Calling). Every bound is sent, not only the
 * changed ones: the docs do not say an omitted field is kept. Only for a profile named exactly "Cape transfers";
 * another profile is never patched (`planOutboundProfile`).
 */
export function boundsPatch(p: OutboundProfile, bounds: OutboundProfileBounds): Record<string, unknown> | null {
  const want = desiredOutboundProfile(bounds), listed = p.whitelisted_destinations;
  const same = Array.isArray(listed) && listed.length === want.whitelisted_destinations.length && want.whitelisted_destinations.every(c => listed.includes(c))
    && p.concurrent_call_limit === want.concurrent_call_limit && p.daily_spend_limit_enabled === true
    && Number(p.daily_spend_limit) === Number(want.daily_spend_limit) && p.max_destination_rate === want.max_destination_rate;
  if (same) return null;
  return { name: p.name ?? want.name, whitelisted_destinations: want.whitelisted_destinations, concurrent_call_limit: want.concurrent_call_limit,
    daily_spend_limit: want.daily_spend_limit, daily_spend_limit_enabled: true, max_destination_rate: want.max_destination_rate };
}

/**
 * D11 (founder, stage 3d): raise Cape's own profile's daily spend limit (named exactly "Cape transfers")
 * from below the install's daily bound up to it, and never past it. A separate, explicit act (Settings → Provider's
 * raise, the MCP tool, `scripts/telnyx-setup.ts --raise-daily-limit`), read back like every write. The patch carries
 * every other bound back exactly as it is. Null when there is nothing to raise, or the profile is not Cape's, or
 * anything about it is already wide (narrow it first). 0099: a repair (`boundsPatch`) now sets the limit to the
 * install's bound as well; this stays the one write that touches the daily limit alone.
 */
export function dailyLimitRaise(p: OutboundProfile, bounds: OutboundProfileBounds): { have: string; want: string; patch: Record<string, unknown> } | null {
  const want = desiredOutboundProfile(bounds);
  if (p.name !== OUTBOUND_PROFILE_NAME || outboundProfileProblems(p, bounds).wide.length) return null;
  const daily = Number(p.daily_spend_limit);
  if (!p.daily_spend_limit_enabled || !Number.isFinite(daily) || daily >= Number(want.daily_spend_limit)) return null;
  return { have: String(p.daily_spend_limit), want: want.daily_spend_limit, patch: { name: p.name, whitelisted_destinations: p.whitelisted_destinations,
    concurrent_call_limit: p.concurrent_call_limit, daily_spend_limit: want.daily_spend_limit, daily_spend_limit_enabled: true,
    max_destination_rate: p.max_destination_rate } };
}

export type OutboundPlan =
  | { action: "keep"; id: string }
  | { action: "attach"; id: string }
  | { action: "update"; id: string; attach: boolean; patch: Record<string, unknown> }
  | { action: "create"; body: ReturnType<typeof desiredOutboundProfile> }
  | { action: "refuse"; reason: string };

/**
 * What `--apply` does about outbound calling, decided read-only (review E7 B1:
 * a name is never a reason to trust a profile's bounds):
 *  - the app's attached profile is named "Cape transfers": PATCH it to the install's bounds when it differs
 *    (`boundsPatch`, 0099), else keep it;
 *  - attached under any other name: keep it when it is narrow, refuse when it is wide: it may serve other
 *    connections, so the operator narrows or detaches it (a FAIL, so `--apply` writes nothing). Cape never changes it;
 *  - none attached: the one profile named exactly "Cape transfers" is attached,
 *    PATCHed to the bounds first when it differs; two such names refuse; none → create it.
 */
export function planOutboundProfile(appOutbound: Record<string, unknown> | null | undefined, named: OutboundProfile[],
  attached: OutboundProfile | null, bounds: OutboundProfileBounds): OutboundPlan {
  const id = appOutbound?.outbound_voice_profile_id;
  if (typeof id === "string" && id) {
    const p = attached ?? { id };
    if (p.name === OUTBOUND_PROFILE_NAME) {
      const patch = boundsPatch(p, bounds);
      return patch ? { action: "update", id, attach: false, patch } : { action: "keep", id };
    }
    if (!outboundProfileProblems(p, bounds).wide.length) return { action: "keep", id };
    return { action: "refuse", reason: `the attached profile ${id} ("${p.name ?? "unnamed"}") is wider than Cape's bounds; narrow it in Mission Control, or detach it so --apply attaches "${OUTBOUND_PROFILE_NAME}"` };
  }
  const ours = named.filter(p => p.name === OUTBOUND_PROFILE_NAME);
  if (ours.length > 1) return { action: "refuse", reason: `${ours.length} profiles are named "${OUTBOUND_PROFILE_NAME}" (${ours.map(p => p.id).join(", ")}); delete or rename all but one` };
  if (!ours.length) return { action: "create", body: desiredOutboundProfile(bounds) };
  const patch = boundsPatch(ours[0], bounds);
  return patch ? { action: "update", id: ours[0].id, attach: true, patch } : { action: "attach", id: ours[0].id };
}

/** The app PATCH's `outbound`: the whole current object back with the profile set, so nothing else in it is reset. */
export function outboundPatch(appOutbound: Record<string, unknown> | null | undefined, profileId: string) {
  return { outbound: { ...(appOutbound ?? {}), outbound_voice_profile_id: profileId } };
}

/**
 * The hold music Cape keeps on Telnyx Media Storage (`lib/driver/telnyx/hold-audio.ts`):
 * the WAV first, since the document names it. Developers.telnyx.com, Media
 * Storage API (read): `POST /v2/media` and `PUT /v2/media/{media_name}`
 * take `multipart/form-data` (`media`, `media_name` on create, `ttl_secs`),
 * at most 20 MB; `GET /v2/media/{media_name}` is the metadata (404 when absent)
 * and `…/download` the bytes. `ttl_secs` defaults to two days, so it is always
 * sent, at the API's maximum (20 years — what the outage Bins have).
 */
export type HoldMediaFile = { name: string; contentType: string; bytes: Uint8Array };
export function desiredHoldMedia(): HoldMediaFile[] {
  return [{ name: HOLD_MEDIA_AUDIO, contentType: "audio/wav", bytes: holdAudioWav() },
    { name: HOLD_MEDIA_DOCUMENT, contentType: "application/xml", bytes: new TextEncoder().encode(holdMediaDocument()) }];
}
/**
 * Stage 6 B4: the outage documents Cape keeps on Telnyx Media Storage — the
 * hangup document first, since the fallback's `<Record action>` names it. The
 * TeXML app's `voice_fallback_url` is the fallback's Media Storage URL
 * (`desiredOutageFallbackUrl`). Whether Telnyx's fetcher serves a Media Storage
 * URL as a fallback document on a real call is what the `outage` harness
 * scenario proves (TX-E2/E3).
 */
export const OUTAGE_HANGUP = "cape-hangup.xml", OUTAGE_FALLBACK = "cape-fallback.xml";
export const desiredOutageFallbackUrl = () => telnyxMediaUrl(OUTAGE_FALLBACK);
export function desiredOutageMedia(baseUrl: string): HoldMediaFile[] {
  const xml = (text: string) => new TextEncoder().encode(text);
  return [{ name: OUTAGE_HANGUP, contentType: "application/xml", bytes: xml(hangupDocument()) },
    { name: OUTAGE_FALLBACK, contentType: "application/xml", bytes: xml(fallbackDocument({ baseUrl, hangupUrl: telnyxMediaUrl(OUTAGE_HANGUP) })) }];
}
// Telnyx refuses ttl_secs >= 630720000 (20 years) with a 422 (seen live).
export const HOLD_MEDIA_TTL_SECS = 630_719_999;
/** A file with less than this left before it expires is re-uploaded. */
export const HOLD_MEDIA_MIN_LIFE_MS = 365 * 24 * 3600_000;
export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export type HoldMediaCheck = { file: HoldMediaFile; want: string } & (
  | { state: "missing" }
  | { state: "ok" | "differs" | "expiring"; have: string; expiresAt: string | null; contentType: string | null });

export function describeHoldMedia(c: HoldMediaCheck): string {
  const name = c.file.name.padEnd(14), size = `${c.file.bytes.length} bytes ${c.file.contentType} sha256 ${c.want.slice(0, 12)}`;
  if (c.state === "missing") return `SET   ${name} (absent)  →  POST /v2/media: ${size}`;
  const now = `sha256 ${c.have.slice(0, 12)}, ${c.contentType ?? "?"}, expires ${c.expiresAt ?? "(unknown)"}`;
  if (c.state === "ok") return `ok    ${name} ${now}, ${telnyxMediaUrl(c.file.name)}`;
  return `SET   ${name} ${now}, ${c.state === "differs" ? "not Cape's bytes" : "expires within a year"}  →  PUT /v2/media/${c.file.name}: ${size}`;
}
