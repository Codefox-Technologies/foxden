/**
 * Prints by default; changes things only with `--apply`, and only when no check FAILed. `npx tsx
 * scripts/telnyx-setup.ts --number <E.164> [--fallback-url …] [--hangup-url …] [--client cli_…] [--apply]`, or
 * `--raise-daily-limit` on its own. The app's current fallback URL is sent back unchanged when none is given: the
 * docs do not say an omitted field is kept. The API key is read from the environment and never printed.
 */
import { parseArgs } from "node:util";
import postgres from "postgres";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { fallbackDocument, hangupDocument } from "@/lib/driver/telnyx/fallback";
import { HOLD_MEDIA_AUDIO, HOLD_MEDIA_DOCUMENT } from "@/lib/driver/telnyx/hold-audio";
import { agentConnectionHave, applySetup, readSetup } from "@/lib/provider/telnyx/apply";
import { describeHoldMedia, desiredAgentConnection, OUTBOUND_PROFILE_NAME, outboundProfileProblems } from "@/lib/provider/telnyx/plan";
import { raiseDailyLimit } from "@/lib/provider/telnyx/resources";
import { upsertProviderNumber } from "@/lib/admin/provider-number";
import { boundsFrom, DEFAULT_TELNYX_OUTBOUND_PROFILE, type OutboundProfileBounds } from "@/lib/outbound/provider-profile";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function profileBounds(): Promise<OutboundProfileBounds> {
  if (!process.env.DATABASE_URL) return DEFAULT_TELNYX_OUTBOUND_PROFILE;
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  try { return boundsFrom((await sql<{ telnyx_profile: unknown }[]>`SELECT telnyx_profile FROM instance_settings WHERE id = 'default'`)[0]?.telnyx_profile ?? null); }
  finally { await sql.end(); }
}
const boundsWords = (b: OutboundProfileBounds) => `${b.countries.join(" + ")}, ${b.concurrentCalls} concurrent, USD ${b.dailySpendLimitUsd.toFixed(2)}/day, USD ${b.maxDestinationRate.toFixed(2)}/min`;

async function main() {
  const { values } = parseArgs({ options: { number: { type: "string" }, "fallback-url": { type: "string" }, "hangup-url": { type: "string" },
    client: { type: "string" }, apply: { type: "boolean", default: false }, "raise-daily-limit": { type: "boolean", default: false } } });
  if (values["raise-daily-limit"]) {
    const r = await raiseDailyLimit(telnyxApi({ apiKey: need("TELNYX_API_KEY"), timeoutMs: 10_000 }), { appId: need("TELNYX_TEXML_APP_ID"), bounds: await profileBounds() });
    console.log(`raised outbound voice profile ${r.id}: daily_spend_limit ${r.was} → ${r.now} (read back)`);
    return;
  }
  const baseUrl = need("BASE_URL").replace(/\/$/, ""), apiKey = need("TELNYX_API_KEY"), appId = need("TELNYX_TEXML_APP_ID"), account = need("TELNYX_ACCOUNT_SID");
  if (!values.number || !/^\+[1-9]\d{6,14}$/.test(values.number)) throw new Error("--number must be E.164");
  const fallbackUrl = values["fallback-url"];
  if (fallbackUrl && (!fallbackUrl.startsWith("https://") || new URL(fallbackUrl).host === new URL(baseUrl).host))
    throw new Error("--fallback-url must be https and not on BASE_URL's host (it has to survive our outage)");
  const connectionId = need("TELNYX_CONNECTION_ID");
  const api = telnyxApi({ apiKey, timeoutMs: 10_000 });
  const out = (line = "") => console.log(line);
  const bounds = await profileBounds();
  const target = { baseUrl, accountSid: account, appId, connectionId, number: values.number, fallbackUrl, bounds };
  const r = await readSetup(api, target);

  out("== Checks (read-only)");
  out(r.accountError === null ? `ok    TELNYX_ACCOUNT_SID answers the TeXML REST API`
    : `FAIL  TELNYX_ACCOUNT_SID: ${r.accountError} — it is the AccountSid on any Telnyx delivery (e.g. the TX-E4 receipt)`);
  const n = r.number;
  out(!n ? `FAIL  ${values.number} is not on this Telnyx account`
    : n.connection_id === appId ? `ok    ${values.number} is on TeXML app ${appId}` : `FAIL  ${values.number} is on connection ${n.connection_id ?? "(none)"}, not ${appId} — assign it in Mission Control → Numbers`);
  for (const [k, v] of Object.entries(r.want)) {
    const same = !(k in r.drift);
    out(`${same ? "ok   " : "SET  "} ${k.padEnd(22)} ${String(r.app[k] ?? "(unset)")}${same ? "" : `  →  ${v}`}`);
  }
  if (!fallbackUrl) out(`${r.app.voice_fallback_url ? "ok   " : "WARN "} voice_fallback_url     ${String(r.app.voice_fallback_url ?? "(unset) — pass --fallback-url once the Bin exists")}`);

  const agents = desiredAgentConnection(baseUrl), agentHave = agentConnectionHave(r.connection);
  out(`-- credential connection ${connectionId} (agents' browser leg)`);
  for (const [k, v] of Object.entries(agents)) {
    const same = agentHave[k as keyof typeof agentHave] === v;
    out(`${same ? "ok   " : "SET  "} ${k.padEnd(26)} ${String(agentHave[k as keyof typeof agentHave] ?? "(unset)")}${same ? "" : `  →  ${v}`}`);
  }
  out(r.numbersOnConnection.length ? `WARN  numbers on the agents' connection: ${r.numbersOnConnection.join(", ")} — move them off it`
    : "ok    no numbers on the agents' connection");

  const ovp = r.outbound, attached = r.attached;
  const profileOf = (id: string) => (attached?.id === id ? attached : r.named.find(p => p.id === id))!;
  out(`-- outbound voice profile (external transfers dial out from the TeXML app; Cape's bounds: ${boundsWords(bounds)}${process.env.DATABASE_URL ? "" : ", the defaults: set DATABASE_URL to read the install's"})`);
  if (ovp.action === "refuse") {
    out(`FAIL  outbound_voice_profile_id  ${ovp.reason}`);
    if (attached) for (const w of outboundProfileProblems(attached, bounds).wide) out(`      ${w}`);
  } else if (ovp.action === "create") {
    out(`SET   outbound_voice_profile_id  (unset)  →  a new "${OUTBOUND_PROFILE_NAME}" profile; --apply would POST /v2/outbound_voice_profiles with:`);
    out("      " + JSON.stringify(ovp.body));
  } else {
    const p = profileOf(ovp.id), { blocking } = outboundProfileProblems(p, bounds);
    const label = `${ovp.id} ("${p.name ?? "unnamed"}"${p.connections_count ? `, ${p.connections_count} connection(s)` : ""})`;
    if (ovp.action === "keep") out(`ok    outbound_voice_profile_id  ${label} — inside Cape's bounds`);
    else if (ovp.action === "attach") out(`SET   outbound_voice_profile_id  (unset)  →  ${label}, inside Cape's bounds`);
    else {
      out(`SET   outbound voice profile ${label} differs from Cape's bounds; --apply PATCHes /v2/outbound_voice_profiles/${ovp.id} first:`);
      for (const [k, v] of Object.entries(ovp.patch)) {
        const was = (p as Record<string, unknown>)[k];
        if (JSON.stringify(was ?? null) !== JSON.stringify(v)) out(`      ${k.padEnd(26)} ${JSON.stringify(was ?? null)}  →  ${JSON.stringify(v)}`);
      }
      out("      body: " + JSON.stringify(ovp.patch));
      if (ovp.attach) out(`SET   outbound_voice_profile_id  (unset)  →  ${ovp.id}, once the PATCH reads back as set`);
    }
    if (blocking.length) out(`WARN  that profile cannot dial what Cape needs: ${blocking.join(", ")} — external transfers will be refused (4xx) and the caller returned`);
  }

  out(`-- hold music on Telnyx Media Storage (uploaded only; not a HoldUrl Telnyx can fetch — holds use BASE_URL's /api/voice/telnyx/hold-music)`);
  for (const c of r.holdMedia) out(describeHoldMedia(c));
  const holdEnv = process.env.CAPE_TELNYX_HOLD_MEDIA;
  if (holdEnv !== undefined) out(`WARN  CAPE_TELNYX_HOLD_MEDIA=${holdEnv} here — unset it: Cape refuses it at boot (a Media Storage URL is not a HoldUrl Telnyx can fetch)`);

  out("\n== Outage fallback: two TeXML Bins (Mission Control → Programmable Voice → TeXML Bin)");
  out("-- 1. cape-hangup (create first; its URL is --hangup-url):\n" + hangupDocument());
  if (values["hangup-url"]) out("-- 2. cape-fallback (its URL is --fallback-url, the TeXML app's voice fallback URL):\n" + fallbackDocument({ baseUrl, hangupUrl: values["hangup-url"] }));
  else out("-- 2. cape-fallback: re-run with --hangup-url <cape-hangup's URL> to print it.");
  out(`
== Operator checklist (TeXML app ${appId})
 [ ] voice URL        ${r.want.voice_url}   (POST)
 [ ] status callback  ${r.want.status_callback}   (POST)
 [ ] fallback URL     the cape-fallback Bin's URL (--fallback-url)
 [ ] the number ${values.number} is assigned to this TeXML app
 [ ] credential connection ${connectionId}: park outbound calls, API version TeXML, webhook ${agents.webhook_event_url}, SIP URI calling disabled (--apply does it)
 [ ] instance env: CAPE_VOICE_DRIVER=telnyx, TELNYX_API_KEY, TELNYX_PUBLIC_KEY, TELNYX_TEXML_APP_ID, TELNYX_CONNECTION_ID, TELNYX_ACCOUNT_SID
     (and no TWILIO_* is needed); restart Next and the engine worker
 [ ] a numbers row for ${values.number} with driver 'telnyx' (--apply does it)
 [ ] an outbound voice profile on the TeXML app inside Cape's bounds: ${boundsWords(bounds)} (the daily limit enforced)
     (--apply attaches "${OUTBOUND_PROFILE_NAME}", creating it, or setting it to these bounds first, as printed above)
 [ ] hold media ${HOLD_MEDIA_AUDIO} + ${HOLD_MEDIA_DOCUMENT} on Telnyx with Cape's bytes (--apply uploads them); NO CAPE_TELNYX_HOLD_MEDIA in
     the instance env — holds fetch ${baseUrl}/api/voice/telnyx/hold-music, which must be reachable from Telnyx`);

  if (!values.apply) { out("\n(dry run — nothing changed; --apply to PATCH the app, upload the hold media and upsert the number)"); return; }

  out("\n== Applying");
  await applySetup(api, target, r, out);
  const sql = postgres(need("DATABASE_URL"), { max: 1 });
  try {
    const result = await upsertProviderNumber(sql, { e164: values.number, driver: "telnyx", clientId: values.client });
    if (result.status === "client_required") throw new Error(`no numbers row for ${values.number}: pass --client <cli_…> to create one`);
    if (result.status === "client_not_found") throw new Error(`no client ${values.client}`);
    out(result.status === "updated" ? `numbers: ${JSON.stringify(result.row)}` : `numbers: created ${JSON.stringify(result.row)}`);
  } finally { await sql.end(); }
}

if (process.argv[1]?.endsWith("telnyx-setup.ts")) main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
