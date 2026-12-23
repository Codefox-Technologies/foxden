import { randomBytes } from "node:crypto";
import { isNotFound, TelnyxApiError, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { applyHoldMedia, applyMedia, checkHoldMedia, checkMedia } from "./apply";
import {
  dailyLimitRaise, desiredAgentConnection, desiredApp, desiredOutageFallbackUrl, desiredOutageMedia, outboundPatch, outboundProfileProblems, OUTBOUND_PROFILE_NAME,
  planAgentConnectionPatch, planApply, planOutboundProfile, type AgentConnection, type HoldMediaCheck, type OutboundProfile,
} from "./plan";
import type { OutboundProfileBounds } from "@/lib/outbound/provider-profile";
import { PHONE } from "@/lib/place-names";

/**
 * A resource Cape did not create is never modified: Cape marks its own with the `cape` tag, and Media Storage files
 * with a `cape-` name. A read-back that is still not as planned is a failure, never a success. Attaching the profile
 * changes the app, so the app must be Cape's too.
 */
const CAPE_TAG = "cape";
export type ResourceKey = "app" | "connection" | "profile" | "outage" | "hold";
export const RESOURCE_KEYS: ResourceKey[] = ["app", "connection", "profile", "outage", "hold"];
interface Diff { field: string; have: string; want: string }
export interface ResourceCheck {
  key: ResourceKey; label: string;
  /** `foreign`: drifted, and not Cape's to change. */
  state: "ok" | "drift" | "missing" | "foreign";
  id: string | null; name: string | null; owned: boolean; diff: Diff[]; detail: string | null;
  canRepair: boolean; canCreate: boolean;
  raise?: { field: "daily_spend_limit"; have: string; want: string };
}
export interface ResourceContext { baseUrl: string; orgName: string; appId: string | null; connectionId: string | null; now?: Date;
  bounds: OutboundProfileBounds }

const show = (v: unknown) => v === undefined || v === null || v === "" ? "(unset)" : typeof v === "string" ? v : JSON.stringify(v);
const tagged = (r: { tags?: unknown }) => Array.isArray(r.tags) && r.tags.includes(CAPE_TAG);
const diffOf = (have: Record<string, unknown>, want: Record<string, unknown>): Diff[] =>
  Object.entries(want).filter(([k, v]) => have[k] !== v).map(([k, v]) => ({ field: k, have: show(have[k]), want: show(v) }));

async function readOr404<T>(api: TelnyxApi, path: string): Promise<T | null> {
  try { return (await api.get<{ data: T }>(path)).data; } catch (error) { if (isNotFound(error)) return null; throw error; }
}
const appPath = (id: string) => `/v2/texml_applications/${encodeURIComponent(id)}`;
const connPath = (id: string) => `/v2/credential_connections/${encodeURIComponent(id)}`;
const profilePath = (id: string) => `/v2/outbound_voice_profiles/${encodeURIComponent(id)}`;
const wantApp = (ctx: ResourceContext) => desiredApp(ctx.baseUrl, desiredOutageFallbackUrl());

type App = Record<string, unknown> & { friendly_name?: string; tags?: string[]; outbound?: Record<string, unknown> | null };
type Connection = AgentConnection & { connection_name?: string; tags?: string[] };

function row(key: ResourceKey, label: string, init: Partial<ResourceCheck>): ResourceCheck {
  return { key, label, state: "ok", id: null, name: null, owned: false, diff: [], detail: null, canRepair: false, canCreate: false, ...init };
}

async function checkApp(api: TelnyxApi, ctx: ResourceContext): Promise<{ check: ResourceCheck; app: App | null }> {
  const label = "TeXML app";
  if (!ctx.appId) return { app: null, check: row("app", label, { state: "missing", detail: `No TeXML app chosen for ${PHONE}`, canCreate: true }) };
  const app = await readOr404<App>(api, appPath(ctx.appId));
  if (!app) return { app, check: row("app", label, { state: "missing", id: ctx.appId, detail: "The chosen app is no longer on the account", canCreate: true }) };
  const owned = tagged(app), diff = diffOf(app, wantApp(ctx));
  const state = !diff.length ? "ok" : owned ? "drift" : "foreign";
  return { app, check: row("app", label, { state, id: ctx.appId, name: app.friendly_name ?? null, owned, diff, canRepair: state === "drift",
    detail: state === "foreign" ? `Not created by ${PHONE}; change it in Mission Control, or let ${PHONE} create its own app` : null, canCreate: state === "foreign" }) };
}

async function checkConnection(api: TelnyxApi, ctx: ResourceContext): Promise<ResourceCheck> {
  const label = "Agents’ connection";
  if (!ctx.connectionId) return row("connection", label, { state: "missing", detail: "No credential connection chosen for agents", canCreate: true });
  const conn = await readOr404<Connection>(api, connPath(ctx.connectionId));
  if (!conn) return row("connection", label, { state: "missing", id: ctx.connectionId, detail: "The chosen connection is no longer on the account", canCreate: true });
  const owned = tagged(conn), patch = planAgentConnectionPatch(conn, ctx.baseUrl);
  const have = { webhook_event_url: conn.webhook_event_url, webhook_api_version: conn.webhook_api_version, call_parking_enabled: conn.outbound?.call_parking_enabled,
    sip_uri_calling_preference: conn.sip_uri_calling_preference };
  const diff = patch ? diffOf(have, { ...desiredAgentConnection(ctx.baseUrl) }) : [];
  const state = !patch ? "ok" : owned ? "drift" : "foreign";
  return row("connection", label, { state, id: ctx.connectionId, name: conn.connection_name ?? null, owned, diff, canRepair: state === "drift",
    detail: state === "foreign" ? `Not created by ${PHONE}; change it in Mission Control, or let ${PHONE} create its own connection` : null, canCreate: state === "foreign" });
}

async function profilePlan(api: TelnyxApi, app: App, bounds: OutboundProfileBounds) {
  const named = (await api.get<{ data: OutboundProfile[] }>("/v2/outbound_voice_profiles", { "filter[name][contains]": OUTBOUND_PROFILE_NAME })).data;
  const attachedId = app.outbound?.outbound_voice_profile_id;
  const attached = typeof attachedId === "string" && attachedId ? await readOr404<OutboundProfile>(api, profilePath(attachedId)) : null;
  return { plan: planOutboundProfile(app.outbound, named, attached, bounds), named, attached };
}

async function checkProfile(api: TelnyxApi, app: App | null, appCheck: ResourceCheck, bounds: OutboundProfileBounds): Promise<ResourceCheck> {
  const label = "Outbound profile";
  if (!app) return row("profile", label, { state: "missing", detail: "Needs the TeXML app first" });
  const { plan, attached, named } = await profilePlan(api, app, bounds);
  const profile = plan.action === "create" ? null : attached ?? named.find(p => "id" in plan && p.id === plan.id) ?? null;
  const base = { id: "id" in plan ? plan.id : null, name: profile?.name ?? null, owned: plan.action !== "refuse" };
  if (plan.action === "keep") {
    const raise = profile ? dailyLimitRaise(profile, bounds) : null;
    return row("profile", label, { ...base, state: "ok", ...(raise ? { raise: { field: "daily_spend_limit", have: raise.have, want: raise.want },
      detail: `Daily spend limit USD ${raise.have}. The daily limit set in Settings → Calling rules is USD ${raise.want}.` } : {}) });
  }
  if (plan.action === "refuse") return row("profile", label, { ...base, state: "foreign", detail: plan.reason,
    diff: attached ? outboundProfileProblems(attached, bounds).wide.map(w => ({ field: "bound", have: w, want: `inside ${PHONE}’s bounds` })) : [] });
  const diff: Diff[] = plan.action === "create" ? [{ field: "outbound_voice_profile_id", have: "(unset)", want: `a new "${OUTBOUND_PROFILE_NAME}" profile` }]
    : plan.action === "attach" ? [{ field: "outbound_voice_profile_id", have: "(unset)", want: plan.id }]
    : Object.entries(plan.patch).filter(([k, v]) => JSON.stringify((profile as Record<string, unknown> | null)?.[k] ?? null) !== JSON.stringify(v))
      .map(([k, v]) => ({ field: k, have: show((profile as Record<string, unknown> | null)?.[k]), want: show(v) }));
  // Attaching writes the app's `outbound`: only an app Cape may change.
  const needsApp = plan.action !== "update" || plan.attach;
  const blocked = needsApp && !appCheck.owned;
  return row("profile", label, { ...base, state: blocked ? "foreign" : "drift", diff, canRepair: !blocked,
    detail: blocked ? `Attaching it changes the TeXML app, which ${PHONE} did not create` : null });
}

function mediaRow(key: "outage" | "hold", label: string, checks: HoldMediaCheck[]): ResourceCheck {
  const bad = checks.filter(c => c.state !== "ok");
  return row(key, label, { state: !bad.length ? "ok" : bad.every(c => c.state === "missing") ? "missing" : "drift", owned: true, canRepair: bad.length > 0,
    name: checks.map(c => c.file.name).join(" + "),
    diff: bad.map(c => ({ field: c.file.name, have: c.state === "missing" ? "(absent)" : c.state === "differs" ? `other bytes (sha256 ${c.have.slice(0, 12)})` : `expires ${c.expiresAt ?? "?"}`,
      want: `${PHONE}’s bytes (sha256 ${c.want.slice(0, 12)}), kept 20 years` })) });
}

export async function checkResources(api: TelnyxApi, ctx: ResourceContext): Promise<ResourceCheck[]> {
  const { check: app, app: appRecord } = await checkApp(api, ctx);
  const connection = await checkConnection(api, ctx);
  const profile = await checkProfile(api, appRecord, app, ctx.bounds);
  const outage = mediaRow("outage", "Outage documents", await checkMedia(api, desiredOutageMedia(ctx.baseUrl), ctx.now));
  const hold = mediaRow("hold", "Hold music", await checkHoldMedia(api, ctx.now));
  return [app, connection, profile, outage, hold];
}

export class RepairRefused extends Error { constructor(readonly code: string) { super(code); } }
const refusedBy = (error: unknown, what: string) => new Error(`${what} refused: ${error instanceof TelnyxApiError ? `HTTP ${error.status}${error.reason ? ` ${error.reason}` : ""}` : String(error)}`);

/** Throws `RepairRefused` for a row that is not Cape's to change or has nothing to repair. */
export async function repairResource(api: TelnyxApi, ctx: ResourceContext, key: ResourceKey): Promise<ResourceCheck> {
  const before = (await checkResources(api, ctx)).find(r => r.key === key)!;
  if (before.state === "ok") return before;
  if (!before.canRepair) throw new RepairRefused(before.state === "foreign" ? "resource_not_capes" : "nothing_to_repair");
  const out = () => {};
  if (key === "outage") await applyMedia(api, await checkMedia(api, desiredOutageMedia(ctx.baseUrl), ctx.now), out, { label: "outage documents" }, ctx.now);
  else if (key === "hold") await applyHoldMedia(api, await checkHoldMedia(api, ctx.now), out, ctx.now);
  else if (key === "app") {
    const app = (await api.get<{ data: App }>(appPath(ctx.appId!))).data;
    const want = wantApp(ctx), drift = Object.fromEntries(Object.entries(want).filter(([k, v]) => app[k] !== v));
    const plan = planApply([], app, drift);
    if ("patch" in plan && plan.patch) try { await api.patchJson(appPath(ctx.appId!), plan.patch); } catch (error) { throw refusedBy(error, "TeXML app PATCH"); }
  } else if (key === "connection") {
    const conn = (await api.get<{ data: Connection }>(connPath(ctx.connectionId!))).data;
    const patch = planAgentConnectionPatch(conn, ctx.baseUrl);
    if (patch) try { await api.patchJson(connPath(ctx.connectionId!), patch); } catch (error) { throw refusedBy(error, "credential connection PATCH"); }
  } else {
    const app = (await api.get<{ data: App }>(appPath(ctx.appId!))).data;
    const { plan } = await profilePlan(api, app, ctx.bounds);
    let attachId: string | null = null;
    if (plan.action === "create") {
      try { attachId = String((await api.postJson<{ data: OutboundProfile }>("/v2/outbound_voice_profiles", plan.body)).data.id); }
      catch (error) { throw refusedBy(error, "outbound voice profile POST"); }
    } else if (plan.action === "update") {
      try { await api.patchJson(profilePath(plan.id), plan.patch); } catch (error) { throw refusedBy(error, "outbound voice profile PATCH"); }
      const after = await api.get<{ data: OutboundProfile }>(profilePath(plan.id));
      if (outboundProfileProblems(after.data, ctx.bounds).wide.length) throw new Error(`outbound profile ${plan.id} is still wider than ${PHONE}'s bounds after its PATCH`);
      if (plan.attach) attachId = plan.id;
    } else if (plan.action === "attach") attachId = plan.id;
    if (attachId) {
      const body = planApply([], app, outboundPatch(app.outbound, attachId));
      if ("patch" in body && body.patch) try { await api.patchJson(appPath(ctx.appId!), body.patch); } catch (error) { throw refusedBy(error, "TeXML app PATCH"); }
    }
  }
  const after = (await checkResources(api, ctx)).find(r => r.key === key)!;
  if (after.state !== "ok") throw new Error(`${after.label} read back not as ${PHONE} needs it: ${after.diff.map(d => `${d.field} ${d.have} (wanted ${d.want})`).join("; ") || after.state}`);
  return after;
}

/** The connection's SIP user and password are random and not kept: agents sign in with per-session credentials. */
export async function createResource(api: TelnyxApi, ctx: ResourceContext, key: "app" | "connection"): Promise<string> {
  const name = `Cape ${ctx.orgName}`.slice(0, 60);
  let id: string;
  if (key === "app") {
    try { id = String((await api.postJson<{ data: { id: string } }>("/v2/texml_applications", { friendly_name: name, ...wantApp(ctx), tags: [CAPE_TAG] })).data.id); }
    catch (error) { throw refusedBy(error, "TeXML app POST"); }
    const after = (await checkResources(api, { ...ctx, appId: id })).find(r => r.key === "app")!;
    if (after.state !== "ok") throw new Error(`the new TeXML app ${id} read back not as ${PHONE} needs it`);
  } else {
    const secret = () => randomBytes(18).toString("base64url");
    const want = desiredAgentConnection(ctx.baseUrl);
    try {
      id = String((await api.postJson<{ data: { id: string } }>("/v2/credential_connections", { connection_name: `${name} agents`.slice(0, 60),
        user_name: `cape${randomBytes(6).toString("hex")}`, password: secret(), active: true, tags: [CAPE_TAG],
        webhook_event_url: want.webhook_event_url, webhook_api_version: want.webhook_api_version, sip_uri_calling_preference: want.sip_uri_calling_preference,
        outbound: { call_parking_enabled: want.call_parking_enabled } })).data.id);
    } catch (error) { throw refusedBy(error, "credential connection POST"); }
    const after = (await checkResources(api, { ...ctx, connectionId: id })).find(r => r.key === "connection")!;
    if (after.state !== "ok") throw new Error(`the new credential connection ${id} read back not as ${PHONE} needs it`);
  }
  return id;
}

/** A read that does not show exactly the new limit with every other bound unchanged is a failure. */
export async function raiseDailyLimit(api: TelnyxApi, ctx: Pick<ResourceContext, "appId" | "bounds">): Promise<{ id: string; was: string; now: string }> {
  if (!ctx.appId) throw new RepairRefused("nothing_to_raise");
  const app = (await api.get<{ data: App }>(appPath(ctx.appId))).data;
  const id = app.outbound?.outbound_voice_profile_id;
  if (typeof id !== "string" || !id) throw new RepairRefused("nothing_to_raise");
  const before = (await api.get<{ data: OutboundProfile }>(profilePath(id))).data;
  const raise = dailyLimitRaise(before, ctx.bounds);
  if (!raise) throw new RepairRefused(before.name === OUTBOUND_PROFILE_NAME ? "nothing_to_raise" : "resource_not_capes");
  try { await api.patchJson(profilePath(id), raise.patch); } catch (error) { throw refusedBy(error, "outbound voice profile PATCH"); }
  const after = (await api.get<{ data: OutboundProfile }>(profilePath(id))).data;
  const same = (k: keyof OutboundProfile) => JSON.stringify(after[k] ?? null) === JSON.stringify(before[k] ?? null);
  if (Number(after.daily_spend_limit) !== Number(raise.want) || after.daily_spend_limit_enabled !== true || outboundProfileProblems(after, ctx.bounds).wide.length
    || !(["whitelisted_destinations", "concurrent_call_limit", "max_destination_rate", "name"] as const).every(same))
    throw new Error(`outbound profile ${id} read back not as raised: daily_spend_limit ${String(after.daily_spend_limit)} (enabled ${String(after.daily_spend_limit_enabled)})`);
  return { id, was: raise.have, now: String(after.daily_spend_limit) };
}
