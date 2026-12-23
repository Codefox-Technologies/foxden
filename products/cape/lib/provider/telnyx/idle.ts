import type { TelnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxMediaUrl } from "@/lib/driver/telnyx/hold-audio";
import { applyMedia, checkMedia } from "./apply";
import { desiredOutageFallbackUrl } from "./plan";
import type { AccountNumber } from "./numbers";

type Voice = AccountNumber & { call_forwarding?: {
  call_forwarding_enabled?: boolean; forwarding_type?: string; forwards_to?: string | null;
} };
type App = { id: string; friendly_name: string; active?: boolean; voice_url: string; voice_method?: string; voice_fallback_url?: string };
type Account = { api: TelnyxApi; texmlAppId: string; accountSid: string };
const apps = "/v2/texml_applications";
const file = { name: "cape-line-closed.xml", contentType: "application/xml",
  bytes: new TextEncoder().encode('<Response><Say>This line is no longer in use.</Say><Hangup/></Response>') };

export async function allPages<T>(api: TelnyxApi, path: string) {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const { data, meta } = await api.get<{ data: T[]; meta?: { total_pages?: number } }>(path,
      { "page[size]": "250", ...(page > 1 ? { "page[number]": String(page) } : {}) });
    rows.push(...data);
    if (!meta?.total_pages && data.length >= 250) throw new Error("number_pagination_unconfirmed");
    if (page >= (meta?.total_pages ?? 1)) return rows;
  }
}

function messageApp(base: string, id: string) {
  return { friendly_name: "Cape idle " + id, voice_method: "get",
    voice_url: base + "/cape-line-closed.xml", voice_fallback_url: telnyxMediaUrl(file.name) };
}
function matches(app: App, want: ReturnType<typeof messageApp>) {
  return app.active !== false && app.friendly_name === want.friendly_name && app.voice_url === want.voice_url &&
    app.voice_method?.toLowerCase() === "get" && app.voice_fallback_url === want.voice_fallback_url;
}

/** The message uses a separate TeXML app so no change touches the other numbers.
 * Serve a static document with the same bytes backed up in Telnyx Media Storage. */
async function ensureMessageApp(account: Account, base: string) {
  const { api, texmlAppId } = account;
  const want = messageApp(base, texmlAppId);
  const checks = await checkMedia(api, [file]);
  if (checks.some(c => c.state === "differs")) throw new Error("foreign_media");
  await applyMedia(api, checks, () => {}, { label: "Idle line message" });
  const result = await api.get<{ data: App[] }>(apps, { "filter[friendly_name]": want.friendly_name });
  const existing = result.data.find(a => matches(a, want));
  if (existing) return existing.id;
  const { data } = await api.postJson<{ data: App }>(apps, { ...want, active: true, tags: ["cape"] });
  if (!data.id || !matches((await api.get<{ data: App }>(apps + "/" + encodeURIComponent(data.id))).data, want))
    throw new Error("unverified_message_app");
  return data.id;
}

export async function telnyxRoutes(account: Account, base: string) {
  const { api, texmlAppId } = account;
  const [inventory, voice, { data: app }] = await Promise.all([
    allPages<AccountNumber>(api, "/v2/phone_numbers"), allPages<Voice>(api, "/v2/phone_numbers/voice"),
    api.get<{ data: App }>(apps + "/" + encodeURIComponent(texmlAppId)),
  ]);
  if (app.id !== texmlAppId || app.active === false || app.voice_url !== base + "/api/voice/telnyx/incoming" ||
      app.voice_method?.toLowerCase() !== "post") throw new Error("unverified_cape_app");
  const want = messageApp(base, texmlAppId);
  const message = inventory.some(n => n.connection_id && n.connection_id !== texmlAppId)
    ? (await api.get<{ data: App[] }>(apps, { "filter[friendly_name]": want.friendly_name })).data.filter(a => matches(a, want)) : [];
  const byId = new Map(voice.map(n => [n.id, n]));
  return inventory.map(n => {
    const v = byId.get(n.id), f = v?.call_forwarding;
    const foreign = !v || v.phone_number !== n.phone_number || v.connection_id !== n.connection_id ||
      n.status !== "active" || f === undefined;
    const forwarded = f?.forwards_to && f.call_forwarding_enabled !== false ? f.forwards_to : null;
    const onMessage = message.some(a => a.id === n.connection_id);
    const kind = foreign || (!onMessage && n.connection_id !== texmlAppId) ? "external"
      : forwarded ? f?.forwarding_type === "always" ? "forward" : "external"
      : onMessage ? "message" : "normal";
    return { kind, id: n.id, e164: n.phone_number, to: forwarded, onMessage,
      voicemail: app.voice_fallback_url === desiredOutageFallbackUrl() ? true : app.voice_fallback_url ? null : false } as const;
  });
}

/** Forwarding is native to the number, including when Cape is unavailable.
 * Only change the connection between our normal and message apps. */
export async function setTelnyxRoute(account: Account, base: string,
  line: { id: string; onMessage: boolean; to: string | null }, target: string) {
  const path = "/v2/phone_numbers/" + encodeURIComponent(line.id);
  const message = target === "message";
  if (message !== line.onMessage) {
    const id = message ? await ensureMessageApp(account, base) : account.texmlAppId;
    await account.api.patchJson(path, { connection_id: id });
    const check = await account.api.get<{ data: AccountNumber }>(path);
    if (check.data.connection_id !== id) throw new Error("connection_unverified");
  }
  const to = message || target === "normal" ? null : target;
  if (line.to !== to) await account.api.patchJson(path + "/voice", { call_forwarding: to
    ? { call_forwarding_enabled: true, forwarding_type: "always", forwards_to: to }
    : { call_forwarding_enabled: false, forwarding_type: "always", forwards_to: line.to } });
}
