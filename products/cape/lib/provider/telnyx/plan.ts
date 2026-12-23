import { createHash } from "node:crypto";
import { HOLD_MEDIA_AUDIO, HOLD_MEDIA_DOCUMENT, holdAudioWav, holdMediaDocument, telnyxMediaUrl } from "@/lib/driver/telnyx/hold-audio";
import { fallbackDocument, hangupDocument } from "@/lib/driver/telnyx/fallback";
import { voiceUrl } from "@/lib/driver/paths";
import type { OutboundProfileBounds } from "@/lib/outbound/provider-profile";
import { PHONE } from "@/lib/place-names";

/** Nothing here talks to Telnyx. */

/** `webhook_api_version: "texml"` can only be set when call parking is included and on, so both go in one PATCH. */
export function desiredAgentConnection(baseUrl: string) {
  return { webhook_event_url: `${baseUrl.replace(/\/$/, "")}/api/voice/telnyx/agent-join`, webhook_api_version: "texml", call_parking_enabled: true,
    sip_uri_calling_preference: "disabled" };
}

export type AgentConnection = { webhook_event_url?: string | null; webhook_api_version?: string; sip_uri_calling_preference?: string | null; outbound?: Record<string, unknown> };

/**
 * `sip_uri_calling_preference: "disabled"`: no outside SIP-URI call reaches the connection. The whole current
 * `outbound` object goes back, so nothing else in it can be reset.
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
 * Nothing at all after a failed check. The PATCH carries the app's current `voice_fallback_url` back when it is not
 * the thing being changed.
 */
export function planApply(failed: string[], app: Record<string, unknown>, drift: Record<string, unknown>):
  { refused: string } | { patch: Record<string, unknown> | null } {
  if (failed.length) return { refused: `a check FAILed (${failed.join(", ")}). Fix it and re-run; nothing was changed` };
  if (!Object.keys(drift).length) return { patch: null };
  // friendly_name and voice_url are required on every PATCH.
  return { patch: { friendly_name: app.friendly_name, voice_url: drift.voice_url ?? app.voice_url,
    ...(app.voice_fallback_url ? { voice_fallback_url: app.voice_fallback_url } : {}), ...drift } };
}

/** As narrow as Telnyx lets it be: each bound is a backstop beneath Cape's own. */
export const OUTBOUND_PROFILE_NAME = "Cape transfers";
export function desiredOutboundProfile(bounds: OutboundProfileBounds) {
  return { name: OUTBOUND_PROFILE_NAME, traffic_type: "conversational", service_plan: "global", usage_payment_method: "rate-deck", enabled: true,
    whitelisted_destinations: [...bounds.countries], concurrent_call_limit: bounds.concurrentCalls, daily_spend_limit: bounds.dailySpendLimitUsd.toFixed(2),
    daily_spend_limit_enabled: true, max_destination_rate: bounds.maxDestinationRate, tags: ["cape"] };
}

export type OutboundProfile = { id: string; name?: string; enabled?: boolean; whitelisted_destinations?: string[]; concurrent_call_limit?: number | null;
  daily_spend_limit?: string | null; daily_spend_limit_enabled?: boolean; max_destination_rate?: number | null; connections_count?: number };

/**
 * A bound being present is not enough, it must be narrow. A value that cannot be read is not proven narrow, so it is
 * `wide`, and a profile with anything `wide` is never `ok`.
 */
export function outboundProfileProblems(p: OutboundProfile, bounds: OutboundProfileBounds): { blocking: string[]; wide: string[] } {
  const want = desiredOutboundProfile(bounds), blocking: string[] = [], wide: string[] = [];
  if (p.enabled === false) blocking.push("disabled");
  const listed = p.whitelisted_destinations;
  for (const country of want.whitelisted_destinations) if (!(listed ?? []).includes(country)) blocking.push(`${country} not in whitelisted_destinations`);
  const extra = (listed ?? []).filter(c => !want.whitelisted_destinations.includes(c));
  if (!Array.isArray(listed)) wide.push("whitelisted_destinations unknown");
  else if (extra.length) wide.push(`whitelisted_destinations has ${extra.join(", ")} (${PHONE}'s bound: ${want.whitelisted_destinations.join(", ")})`);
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
 * Every bound is sent, not only the changed ones: the docs do not say an omitted field is kept. Only for a profile
 * named exactly "Cape transfers"; another is never patched.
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
 * Never past the install's daily bound, and only on Cape's own profile. Null when anything about it is already wide:
 * narrow it first.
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
 * A name is never a reason to trust a profile's bounds. One under another name is kept when narrow and refused when
 * wide, and Cape never changes it: it may serve other connections.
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
    return { action: "refuse", reason: `the attached profile ${id} ("${p.name ?? "unnamed"}") is wider than ${PHONE}'s bounds; narrow it in Mission Control, or detach it so --apply attaches "${OUTBOUND_PROFILE_NAME}"` };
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

/** The WAV first, since the document names it. `ttl_secs` defaults to two days, so it is always sent, at the maximum. */
export type HoldMediaFile = { name: string; contentType: string; bytes: Uint8Array };
export function desiredHoldMedia(): HoldMediaFile[] {
  return [{ name: HOLD_MEDIA_AUDIO, contentType: "audio/wav", bytes: holdAudioWav() },
    { name: HOLD_MEDIA_DOCUMENT, contentType: "application/xml", bytes: new TextEncoder().encode(holdMediaDocument()) }];
}
/** The hangup document first, since the fallback's `<Record action>` names it. */
const OUTAGE_HANGUP = "cape-hangup.xml", OUTAGE_FALLBACK = "cape-fallback.xml";
export const desiredOutageFallbackUrl = () => telnyxMediaUrl(OUTAGE_FALLBACK);
export function desiredOutageMedia(baseUrl: string): HoldMediaFile[] {
  const xml = (text: string) => new TextEncoder().encode(text);
  return [{ name: OUTAGE_HANGUP, contentType: "application/xml", bytes: xml(hangupDocument()) },
    { name: OUTAGE_FALLBACK, contentType: "application/xml", bytes: xml(fallbackDocument({ baseUrl, hangupUrl: telnyxMediaUrl(OUTAGE_HANGUP) })) }];
}
// Telnyx refuses ttl_secs >= 630720000 (20 years) with a 422.
export const HOLD_MEDIA_TTL_SECS = 630_719_999;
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
