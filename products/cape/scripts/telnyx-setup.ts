/**
 * Prepare an instance's Telnyx side (slice 2) — prints by default, changes
 * things only with `--apply`.
 *
 *   BASE_URL=… TELNYX_API_KEY=… TELNYX_TEXML_APP_ID=… TELNYX_ACCOUNT_SID=… DATABASE_URL=… \
 *     npx tsx scripts/telnyx-setup.ts --number +14125550123 \
 *       [--fallback-url https://…/cape-fallback] [--hangup-url https://…/cape-hangup] [--client cli_…] [--apply]
 *
 * What it does, in order:
 *  1. **Checks** (read-only GETs): the account id answers the TeXML REST API;
 *     the number is on the TeXML app; the app's current voice URL, method,
 *     status callback and fallback URL — each compared with what Cape needs.
 *  2. **Prints the two outage documents** (hangup first: its URL goes into the
 *     fallback's `<Record action>`) and the operator checklist. Cape keeps them
 *     as Telnyx **Media Storage** files — the spike's are
 *     `https://api.telnyx.com/v2/media/cape-fallback.xml` and `…/cape-hangup.xml`,
 *     created with `POST /v2/media` and edited in place with
 *     `PUT /v2/media/<name>` — and a Media Storage URL is accepted as the TeXML
 *     app's `voice_fallback_url` (it is not fetchable as a hold's `HoldUrl`:
 *     `lib/driver/telnyx/hold-audio.ts`). Portal TeXML Bins, which the printed
 *     heading still names, really have no API; this script uploads neither kind
 *     yet (stage 6 B4 does, from Settings → Provider).
 *  3. **With `--apply`**, and only when no check FAILed: PATCHes the TeXML
 *     app (voice URL, POST, status callback, and the fallback URL when
 *     `--fallback-url` is given — otherwise the app's current one is sent back
 *     unchanged, since the docs do not say an omitted field is kept), re-reads
 *     the app and prints what it now says; PATCHes the agents' credential
 *     connection (slice 3: park outbound calls, TeXML, the agent-join webhook;
 *     review E1 B1: SIP-URI calling disabled — `TELNYX_CONNECTION_ID`) and
 *     re-reads it; and upserts the `numbers` row with
 *     `driver = 'telnyx'` (an existing row is switched; a new one needs
 *     `--client`, whose tenant it takes).
 *  4. **Slice 6, outbound calling** (external transfers dial out from the
 *     TeXML app, which needs an outbound voice profile): checks the profile
 *     the app has, read-only, against the install's bounds (Settings → Calling,
 *     read from DATABASE_URL when it is set; else Cape's defaults: US, ZA, AE,
 *     GB only, at most 3 concurrent calls, an enforced daily spend limit of at
 *     most USD 25.00, a per-minute rate ceiling of at most USD 0.50;
 *     `desiredOutboundProfile`). Review E7 B1: a bound must be NARROW, not
 *     merely set, and a name proves nothing. With none attached, `--apply`
 *     attaches the account's one "Cape transfers" profile, PATCHing it to those
 *     bounds first when it differs and printing each field that changes, or
 *     creates it. An attached "Cape transfers" is PATCHed to the bounds when it
 *     differs; any other attached profile is kept when narrow and otherwise
 *     FAILs the check (it may be shared). Every
 *     profile write and the attach are read back and checked.
 *  5. **Hold music on Telnyx** (`lib/driver/telnyx/hold-audio.ts`):
 *     checks, read-only, that Media Storage holds `cape-hold.wav` and
 *     `cape-hold.xml` with exactly Cape's bytes (sha256 of the download) and
 *     at least a year left before they expire; `--apply` uploads a missing
 *     one (`POST /v2/media`) and replaces a different or expiring one
 *     (`PUT /v2/media/{name}`), WAV first, then reads both back. Not yet a
 *     `HoldUrl`: Telnyx cannot fetch `/v2/media/<name>` unauthenticated, so
 *     holds stay on Cape's route and `CAPE_TELNYX_HOLD_MEDIA` is refused
 *     (`lib/driver/telnyx/hold-audio.ts`).
 *
 * Nothing else is ever sent. The API key is read from the environment and
 * never printed.
 *
 *   TELNYX_API_KEY=… TELNYX_TEXML_APP_ID=… npx tsx scripts/telnyx-setup.ts --raise-daily-limit
 *
 * D11 (stage 3d), on its own: raises the app's "Cape transfers" profile's daily
 * spend limit to the install's daily bound (`dailyLimitRaise`), reads it back
 * and prints before and after. Settings →
 * Provider does the same, access-logged.
 *
 * Stage 6 B0: a thin CLI. The planners live in `lib/provider/telnyx/plan.ts`,
 * the reads and writes in `lib/provider/telnyx/apply.ts` (shared with Settings →
 * Provider); this file parses arguments, prints, and upserts the number.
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

/** 0099: the install's outbound profile bounds, from its database when DATABASE_URL is set; else Cape's defaults. */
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

  // Slice 3: the agents' credential connection (the browser leg's join path).
  const agents = desiredAgentConnection(baseUrl), agentHave = agentConnectionHave(r.connection);
  out(`-- credential connection ${connectionId} (agents' browser leg)`);
  for (const [k, v] of Object.entries(agents)) {
    const same = agentHave[k as keyof typeof agentHave] === v;
    out(`${same ? "ok   " : "SET  "} ${k.padEnd(26)} ${String(agentHave[k as keyof typeof agentHave] ?? "(unset)")}${same ? "" : `  →  ${v}`}`);
  }
  out(r.numbersOnConnection.length ? `WARN  numbers on the agents' connection: ${r.numbersOnConnection.join(", ")} — move them off it`
    : "ok    no numbers on the agents' connection");

  // Slice 6: outbound calling for external transfers.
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
