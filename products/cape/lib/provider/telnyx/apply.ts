import { isNotFound, TelnyxApiError, type TelnyxApi } from "@/lib/driver/telnyx/api";
import {
  desiredApp, desiredHoldMedia, describeHoldMedia, HOLD_MEDIA_MIN_LIFE_MS, HOLD_MEDIA_TTL_SECS, outboundPatch,
  outboundProfileProblems, OUTBOUND_PROFILE_NAME, planAgentConnectionPatch, planApply, planOutboundProfile, sha256,
  type AgentConnection, type HoldMediaCheck, type HoldMediaFile, type OutboundPlan, type OutboundProfile,
} from "./plan";
import type { OutboundProfileBounds } from "@/lib/outbound/provider-profile";

/**
 * Reading and changing an instance's Telnyx side (stage 6 B0: lifted out of
 * `scripts/telnyx-setup.ts`). `readSetup` only GETs; `applySetup` writes, and
 * only what `./plan.ts` decided from that reading — each write through the
 * shared client (`lib/driver/telnyx/api.ts`, which waits out a 429 where asking
 * again is safe) and each read back before the next is sent.
 */

const why = (error: unknown) => error instanceof TelnyxApiError ? `HTTP ${error.status}${error.reason ? ` ${error.reason}` : ""}` : String(error);

/** Read-only: each hold media file's state, by the sha256 of what Telnyx serves back. */
export const checkHoldMedia = (api: TelnyxApi, now = new Date()) => checkMedia(api, desiredHoldMedia(), now);

/** Read-only (stage 6 B4: any of Cape's Media Storage files): each file's state, by the sha256 of what Telnyx serves back. */
export async function checkMedia(api: TelnyxApi, files: HoldMediaFile[], now = new Date()): Promise<HoldMediaCheck[]> {
  const checks: HoldMediaCheck[] = [];
  for (const file of files) {
    const path = `/v2/media/${encodeURIComponent(file.name)}`, want = sha256(file.bytes);
    let data: { expires_at?: string | null; content_type?: string | null };
    try { ({ data } = await api.get<{ data: typeof data }>(path)); }
    catch (error) {
      if (isNotFound(error)) { checks.push({ file, want, state: "missing" }); continue; }
      throw new Error(`GET ${path}: ${why(error)}`);
    }
    let bytes: Uint8Array;
    try { bytes = await api.getBytes(`${path}/download`); }
    catch (error) { throw new Error(`GET ${path}/download: ${why(error)}`); }
    const have = sha256(bytes), expiresAt = data.expires_at ?? null;
    const expiring = !expiresAt || !(new Date(expiresAt).getTime() - now.getTime() >= HOLD_MEDIA_MIN_LIFE_MS);
    checks.push({ file, want, have, expiresAt, contentType: data.content_type ?? null, state: have !== want ? "differs" : expiring ? "expiring" : "ok" });
  }
  return checks;
}

/**
 * Upload what is absent, replace what differs or is expiring (in `checks`
 * order, the WAV before the document that names it), then read every file
 * back and throw unless each is now Cape's bytes.
 */
export const applyHoldMedia = (api: TelnyxApi, checks: HoldMediaCheck[], out: (line: string) => void, now = new Date()) =>
  applyMedia(api, checks, out, { label: "hold media", unsetHint: ", leave CAPE_TELNYX_HOLD_MEDIA unset" }, now);

/** Stage 6 B4: the same for any of Cape's Media Storage files, in `checks` order, read back. */
export async function applyMedia(api: TelnyxApi, checks: HoldMediaCheck[], out: (line: string) => void, what: { label: string; unsetHint?: string },
  now = new Date()): Promise<void> {
  const todo = checks.filter(c => c.state !== "ok");
  if (!todo.length) { out(`${what.label} already as needed`); return; }
  for (const c of todo) {
    const form = new FormData();
    form.append("media", new Blob([c.file.bytes as Uint8Array<ArrayBuffer>], { type: c.file.contentType }), c.file.name);
    if (c.state === "missing") form.append("media_name", c.file.name);
    form.append("ttl_secs", String(HOLD_MEDIA_TTL_SECS));
    const path = c.state === "missing" ? "/v2/media" : `/v2/media/${encodeURIComponent(c.file.name)}`, method = c.state === "missing" ? "POST" : "PUT";
    try { await api.sendMultipart(method, path, form); }
    catch (error) { throw new Error(`${what.label} ${method} ${path} refused: ${why(error)}`); }
    out(`${method === "POST" ? "uploaded" : "replaced"} ${c.file.name} (${c.file.bytes.length} bytes, sha256 ${c.want.slice(0, 12)})`);
  }
  const after = await checkMedia(api, checks.map(c => c.file), now);
  for (const c of after) out(describeHoldMedia(c));
  const wrong = after.filter(c => c.state !== "ok");
  if (wrong.length) throw new Error(`${what.label} read back wrong: ${wrong.map(c => `${c.file.name} ${c.state}`).join(", ")}${what.unsetHint ?? ""}`);
}

/** The instance's Telnyx resources a setup run reads and, with `--apply`, converges. */
export interface SetupTarget { baseUrl: string; accountSid: string; appId: string; connectionId: string; number: string; fallbackUrl?: string;
  /** 0099: the install's outbound profile bounds (`readProfileBounds`). */
  bounds: OutboundProfileBounds }

/** Everything `readSetup` saw, and what the planners make of it. Nothing in it was written. */
export interface SetupReading {
  /** null: the account id answers the TeXML REST API; else why not. */
  accountError: string | null;
  /** The number on this account, or null when it is not on it. */
  number: { phone_number: string; connection_id: string | null } | null;
  app: Record<string, unknown>;
  want: ReturnType<typeof desiredApp>;
  /** The app fields that differ from `want`, at their wanted values. */
  drift: Record<string, unknown>;
  connection: AgentConnection;
  agentPatch: Record<string, unknown> | null;
  /** Numbers on the agents' credential connection (none are expected). */
  numbersOnConnection: string[];
  appOutbound: Record<string, unknown> | null | undefined;
  named: OutboundProfile[];
  attached: OutboundProfile | null;
  outbound: OutboundPlan;
  holdMedia: HoldMediaCheck[];
  /** The checks that FAILed: `--apply` writes nothing while any is here. */
  failed: string[];
}

/** Read-only: the account, the number, the TeXML app, the agents' connection, the outbound profile and the hold media. */
export async function readSetup(api: TelnyxApi, target: SetupTarget): Promise<SetupReading> {
  const failed: string[] = [];
  let accountError: string | null = null;
  try { await api.get(`/v2/texml/Accounts/${encodeURIComponent(target.accountSid)}/Calls`, { PageSize: "1" }); }
  catch (error) { failed.push("TELNYX_ACCOUNT_SID"); accountError = error instanceof Error ? error.message : String(error); }
  const numbers = await api.get<{ data: Array<{ phone_number: string; connection_id: string | null }> }>("/v2/phone_numbers", { "filter[phone_number]": target.number });
  const number = numbers.data.find(d => d.phone_number === target.number) ?? null;
  if (number?.connection_id !== target.appId) failed.push("number");
  const { data: app } = await api.get<{ data: Record<string, unknown> }>(`/v2/texml_applications/${encodeURIComponent(target.appId)}`);
  const want = desiredApp(target.baseUrl, target.fallbackUrl);
  const drift: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(want)) if (app[k] !== v) drift[k] = v;
  // Slice 3: the agents' credential connection (the browser leg's join path).
  const { data: connection } = await api.get<{ data: AgentConnection }>(`/v2/credential_connections/${encodeURIComponent(target.connectionId)}`);
  // Review E1 B1: a number on this connection would be a way in from outside; none is expected.
  const onConnection = await api.get<{ data: Array<{ phone_number: string }> }>("/v2/phone_numbers", { "filter[connection_id]": target.connectionId });
  // Slice 6: outbound calling for external transfers.
  const appOutbound = app.outbound as Record<string, unknown> | null | undefined;
  const named = (await api.get<{ data: OutboundProfile[] }>("/v2/outbound_voice_profiles", { "filter[name][contains]": OUTBOUND_PROFILE_NAME })).data;
  const attachedId = appOutbound?.outbound_voice_profile_id;
  const attached = typeof attachedId === "string" && attachedId
    ? (await api.get<{ data: OutboundProfile }>(`/v2/outbound_voice_profiles/${encodeURIComponent(attachedId)}`)).data : null;
  const outbound = planOutboundProfile(appOutbound, named, attached, target.bounds);
  if (outbound.action === "refuse") failed.push("outbound voice profile");
  const holdMedia = await checkHoldMedia(api);
  return { accountError, number, app, want, drift, connection, agentPatch: planAgentConnectionPatch(connection, target.baseUrl),
    numbersOnConnection: onConnection.data.map(d => d.phone_number), appOutbound, named, attached, outbound, holdMedia, failed };
}

/** The connection's fields `desiredAgentConnection` names, as read. */
export function agentConnectionHave(conn: AgentConnection) {
  return { webhook_event_url: conn.webhook_event_url ?? null, webhook_api_version: conn.webhook_api_version ?? null,
    call_parking_enabled: conn.outbound?.call_parking_enabled ?? null, sip_uri_calling_preference: conn.sip_uri_calling_preference ?? null };
}

/**
 * `--apply`'s writes, in order, each read back: the hold media; the outbound
 * profile (created, or set to the install's bounds, then attached); the TeXML app; the agents'
 * credential connection. Refused outright — nothing sent — after any FAILed
 * check. Throws at the first write or read-back that is not as planned.
 */
export async function applySetup(api: TelnyxApi, target: SetupTarget, reading: SetupReading, out: (line: string) => void): Promise<void> {
  const { failed, app, outbound: ovp, appOutbound } = reading;
  const drift = { ...reading.drift };
  const checked = planApply(failed, app, drift);
  if ("refused" in checked) throw new Error(`--apply refused: ${checked.refused}`);
  if (ovp.action === "refuse") throw new Error(`--apply refused: ${ovp.reason}`); // planApply already refused it (it is in `failed`)
  await applyHoldMedia(api, reading.holdMedia, out);
  const narrowOrThrow = (p: OutboundProfile, what: string) => {
    const { wide } = outboundProfileProblems(p, target.bounds);
    if (wide.length) throw new Error(`${what} is still wider than Cape's bounds (${wide.join(", ")}); nothing attached; fix it in Mission Control`);
  };
  const profile = async (id: string) => (await api.get<{ data: OutboundProfile }>(`/v2/outbound_voice_profiles/${encodeURIComponent(id)}`)).data;
  let attachId: string | null = null;
  if (ovp.action === "create") {
    let created: OutboundProfile;
    try { created = (await api.postJson<{ data: OutboundProfile }>("/v2/outbound_voice_profiles", ovp.body)).data; }
    catch (error) { throw new Error(`outbound voice profile POST refused: ${why(error)}`); }
    attachId = String(created.id);
    out(`created outbound voice profile ${attachId} ("${OUTBOUND_PROFILE_NAME}")`);
    narrowOrThrow(await profile(attachId), `the new profile ${attachId}`);
  } else if (ovp.action === "update") {
    try { await api.patchJson(`/v2/outbound_voice_profiles/${encodeURIComponent(ovp.id)}`, ovp.patch); }
    catch (error) { throw new Error(`outbound voice profile PATCH refused: ${why(error)}`); }
    const after = await profile(ovp.id);
    narrowOrThrow(after, `profile ${ovp.id} after its PATCH`);
    out(`set outbound voice profile ${ovp.id} to Cape's bounds: ${JSON.stringify({ whitelisted_destinations: after.whitelisted_destinations,
      concurrent_call_limit: after.concurrent_call_limit, daily_spend_limit: after.daily_spend_limit, daily_spend_limit_enabled: after.daily_spend_limit_enabled,
      max_destination_rate: after.max_destination_rate })}`);
    if (ovp.attach) attachId = ovp.id;
  } else if (ovp.action === "attach") attachId = ovp.id;
  if (attachId) Object.assign(drift, outboundPatch(appOutbound, attachId));
  const plan = planApply(failed, app, drift);
  if ("refused" in plan) throw new Error(`--apply refused: ${plan.refused}`);
  const appPath = `/v2/texml_applications/${encodeURIComponent(target.appId)}`;
  if (plan.patch) {
    try { await api.patchJson(appPath, plan.patch); }
    catch (error) { throw new Error(`TeXML app PATCH refused: ${why(error)}`); }
    out(`patched TeXML app: ${Object.keys(drift).join(", ")}`);
    const { data: after } = await api.get<{ data: Record<string, unknown> }>(appPath);
    for (const k of [...Object.keys(reading.want), "voice_fallback_url"].filter((k, i, all) => all.indexOf(k) === i))
      out(`${after[k] === app[k] ? "same " : "now  "} ${k.padEnd(22)} ${String(after[k] ?? "(unset)")}${after[k] === app[k] ? "" : `  (was ${String(app[k] ?? "(unset)")})`}`);
    out(`now   outbound               ${JSON.stringify(after.outbound ?? null)}`);
    // Review E7 B1: the attach is proven by the read-back, not by the 2xx.
    const nowId = (after.outbound as Record<string, unknown> | null | undefined)?.outbound_voice_profile_id;
    if (attachId && nowId !== attachId) throw new Error(`the TeXML app's outbound_voice_profile_id reads back ${String(nowId ?? "(unset)")}, not ${attachId}; attach it in Mission Control`);
  } else out("TeXML app already as needed");
  if (reading.agentPatch) {
    const connPath = `/v2/credential_connections/${encodeURIComponent(target.connectionId)}`;
    try { await api.patchJson(connPath, reading.agentPatch); }
    catch (error) { throw new Error(`credential connection PATCH refused: ${why(error)}`); }
    const { data: after } = await api.get<{ data: AgentConnection }>(connPath);
    out(`patched credential connection: webhook_event_url=${after.webhook_event_url} webhook_api_version=${after.webhook_api_version} call_parking_enabled=${String(after.outbound?.call_parking_enabled)} sip_uri_calling_preference=${String(after.sip_uri_calling_preference)}`);
  } else out("credential connection already as needed");
}
