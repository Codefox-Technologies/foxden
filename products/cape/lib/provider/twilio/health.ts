import type twilio from "twilio";
import { serverSettingPlace } from "@codefox/shared/access";
import { serverSetupUrl } from "@/lib/config/org";
import { sql } from "@/lib/db/client";
import type { Env } from "@/lib/config/env";
import { backupsRow } from "../backups";
import { readBackupStamps } from "@/lib/recording/backup-stamps";
import { engineRunning, receivedRows, row, type HealthRow, type SelfCheck, type Tone } from "../health-rows";
import { capeWebhooks, fallbackOf, isCapeUrl, listTwilioNumbers, pointedHere, targetOf, type TwilioNumber } from "./numbers";
import { twilioCountryPermission } from "@/lib/driver/twilio/geo";
import { allowedCountriesEverywhere } from "@/lib/outbound/rate-warm";
import { countryList, geoPermissionsFix } from "@/lib/outbound/rule-words";
import { PHONE } from "@/lib/place-names";

/**
 * Changes nothing on Twilio: the TwiML Apps are the operator's. A softphone app whose Voice URL is not Cape's means
 * no agent can ever answer, silently.
 */
type Client = ReturnType<typeof twilio>;
/** Where the server's own settings are changed. */
const where = () => serverSettingPlace(serverSetupUrl() !== null, PHONE, "cape");
export interface TwilioHealth { checkedAt: string; rows: HealthRow[] }
export interface TwilioHealthInput { client: Client; env: Env; selfCheck?: SelfCheck; now?: Date;
  /** Null: the engine didn't say. */
  outboundOn?: boolean | null }

const statusOf = (error: unknown) => typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
const codeOf = (error: unknown) => typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
function failure(error: unknown): { tone: Tone; why: string; fix: string } {
  const status = statusOf(error);
  if (status === 401 || status === 403) return { tone: "danger", why: "Twilio refused the server's API key",
    fix: `Check TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET belong to TWILIO_ACCOUNT_SID, were made in the account's region (CAPE_TWILIO_REGION, us1 unset: Twilio's keys work in one region only) and have not been deleted. Change them ${where()}` };
  if ((typeof status === "number" && status >= 500) || (status === undefined && typeof codeOf(error) === "string" && /^E[A-Z_]+$/.test(codeOf(error) as string)))
    return { tone: "warn", why: "Twilio did not answer", fix: "Check again in a minute" };
  return { tone: "danger", why: `Twilio answered ${typeof status === "number" ? status : "with an error"}: ${error instanceof Error ? error.message : String(error)}`, fix: "Check the account in the Twilio Console" };
}

interface AppWant { voiceUrl: string; statusCallback: string | null }
type AppRead = { voiceUrl: string | null; voiceMethod: string | null; statusCallback: string | null; statusCallbackMethod: string | null; friendlyName: string | null };
async function readApp(client: Client, sid: string): Promise<AppRead | null> {
  try {
    const a = await client.applications(sid).fetch();
    return { voiceUrl: a.voiceUrl || null, voiceMethod: a.voiceMethod || null, statusCallback: a.statusCallback || null,
      statusCallbackMethod: a.statusCallbackMethod || null, friendlyName: a.friendlyName || null };
  } catch (error) { if (statusOf(error) === 404) return null; throw error; }
}
const post = (method: string | null) => (method ?? "POST").toUpperCase() === "POST";

/**
 * Without Cape's Status Callback URL agents still join, but every agent-leg hang-up waits out its 60 s deadline, so
 * that is a `warn`.
 */
async function appRow(client: Client, input: { key: string; label: string; envName: string; sid: string | undefined; want: AppWant; unset: string; what: string }): Promise<HealthRow> {
  const { key, label, envName, sid, want } = input;
  const make = `Make a TwiML App in the Twilio Console with Voice URL ${want.voiceUrl}${want.statusCallback ? ` and Status Callback URL ${want.statusCallback}` : ""} (POST)`;
  if (!sid) return row(key, label, "danger", `${envName} is not set, so ${input.unset}`, `${make}, then set ${envName} to its AP… id ${where()}`);
  let app: AppRead | null;
  try { app = await readApp(client, sid); } catch (error) { const f = failure(error); return row(key, label, f.tone, `${sid}: ${f.why}`, f.fix); }
  if (!app) return row(key, label, "danger", `${envName} names ${sid}, which is not a TwiML App on this account, so ${input.unset}`, `${make}, then set ${envName} to its AP… id ${where()}`);
  const name = app.friendlyName ? `${app.friendlyName} (${sid})` : sid;
  if (!isCapeUrl(app.voiceUrl, want.voiceUrl) || !post(app.voiceMethod))
    return row(key, label, "danger", `${name}: its Voice URL is ${app.voiceUrl ? `${app.voiceMethod ?? "POST"} ${app.voiceUrl}` : "not set"}, so ${input.unset}`,
      `In the Twilio Console set its Voice URL to ${want.voiceUrl} (POST)`);
  if (want.statusCallback && (!isCapeUrl(app.statusCallback, want.statusCallback) || !post(app.statusCallbackMethod)))
    return row(key, label, "warn", `${name} ${input.what}, but its Status Callback URL is ${app.statusCallback ?? "not set"}: every agent hang-up then waits out its 60 s deadline`,
      `In the Twilio Console set its Status Callback URL to ${want.statusCallback} (POST)`);
  return row(key, label, "on", `${name} ${input.what}`);
}

function numbersRow(ours: string[], listed: TwilioNumber[], baseUrl: string): HealthRow {
  const want = capeWebhooks(baseUrl), label = `Numbers pointed at ${PHONE}`;
  if (!ours.length) {
    const pointed = listed.filter(n => targetOf(n, want).kind === "cape").length;
    return row("resources", label, "warn", pointed ? `${pointed} on the account ${pointed === 1 ? "is" : "are"} pointed here but not yet given a line in ${PHONE}` : `No number on this account is pointed at ${PHONE} yet`,
      "Attach a number below");
  }
  const missing: string[] = [], elsewhere: string[] = [], noCallback: string[] = [], noBin: string[] = [];
  for (const e164 of ours) {
    const n = listed.find(l => l.e164 === e164);
    if (!n) { missing.push(e164); continue; }
    if (targetOf(n, want).kind !== "cape") { elsewhere.push(e164); continue; }
    if (!pointedHere(n, want)) noCallback.push(e164);
    if (!fallbackOf(n).bin) noBin.push(e164);
  }
  const problems = [missing.length ? `${missing.join(", ")} not on this Twilio account` : null, elsewhere.length ? `${elsewhere.join(", ")} answering somewhere else` : null].filter(Boolean);
  if (problems.length) return row("resources", label, "danger", problems.join("; "), elsewhere.length ? "Attach the number below" : `Buy or port the number into this Twilio account, or point ${PHONE} at the account that has it`);
  const notes = [noCallback.length ? `${noCallback.join(", ")} without ${PHONE}'s status callback (every hang-up waits out its 60 s deadline)` : null,
    noBin.length ? `${noBin.join(", ")} with no TwiML Bin voice fallback (callers hear nothing while this server is down)` : null].filter(Boolean);
  if (notes.length) return row("resources", label, "warn", notes.join("; "), noCallback.length ? "Re-check the number below: it sets the status callback" : `Set up the outage message below: ${PHONE} then sets it on every number`);
  return row("resources", label, "on", `${ours.length} ${ours.length === 1 ? "number" : "numbers"} pointed at ${PHONE}, each with a TwiML Bin voice fallback`);
}

/** A country Twilio wouldn't answer for is said as that, never guessed. */
async function geoRow(client: Client, outboundOn: boolean | null | undefined): Promise<HealthRow> {
  const label = "Geo permissions";
  const allowed = await allowedCountriesEverywhere();
  if (!allowed.length) return row("geo", label, "off", "No country is allowed in Settings → Calling rules yet");
  const read = twilioCountryPermission(client);
  const answers = await Promise.all(allowed.map(async country => ({ country, ...await read(country) })));
  const blocked = answers.filter(a => a.state === "blocked").map(a => a.country);
  const unknown = answers.filter(a => a.state === "unknown");
  if (blocked.length) return row("geo", label, outboundOn === false ? "warn" : "danger",
    `Twilio blocks calls to ${countryList(blocked)}, which Settings → Calling rules allows: ${outboundOn === false
      ? "outbound calling is off for this install, so nothing is refused yet" : "every outbound call or outside transfer there is refused (Twilio error 21215)"}`,
    geoPermissionsFix(blocked));
  if (unknown.length) return row("geo", label, "warn", `${PHONE} couldn’t check them for ${countryList(unknown.map(u => u.country))}: ${unknown[0].why}`,
    `Check them by hand. ${geoPermissionsFix(unknown.map(u => u.country))}`);
  return row("geo", label, "on", `This account may call ${countryList(allowed)} (ordinary numbers): every country Settings → Calling rules allows`);
}

export async function twilioHealth(input: TwilioHealthInput): Promise<TwilioHealth> {
  const { client, env: e } = input, now = input.now ?? new Date(), rows: HealthRow[] = [];
  const base = e.BASE_URL.replace(/\/$/, "");

  let listed: TwilioNumber[] | null = null;
  try { listed = await listTwilioNumbers(client); }
  catch (error) { const f = failure(error); rows.push(row("key", "Twilio key", f.tone, f.why, f.fix)); }
  if (listed) {
    rows.push(row("key", "Twilio key", "on", `The server's API key works on account ${e.TWILIO_ACCOUNT_SID}`));
    const ours = (await sql<{ e164: string }[]>`SELECT e164 FROM numbers WHERE driver = 'twilio' ORDER BY e164`).map(n => n.e164);
    rows.push(numbersRow(ours, listed, base));
  } else rows.push(row("resources", `Numbers pointed at ${PHONE}`, "off", "Needs a working key first"));

  if (listed) {
    rows.push(await appRow(client, { key: "join-app", label: "Softphone app", envName: "TWILIO_TWIML_APP_SID", sid: e.TWILIO_TWIML_APP_SID,
      want: { voiceUrl: `${base}/api/voice/twilio/agent-join`, statusCallback: `${base}/api/voice/twilio/call-status` },
      unset: `agents have no softphone and no call can be answered in ${PHONE}`, what: "joins agents' browsers to calls" }));
    rows.push(await appRow(client, { key: "preflight-app", label: "Headset check app", envName: "TWILIO_PREFLIGHT_APP_SID", sid: e.TWILIO_PREFLIGHT_APP_SID,
      want: { voiceUrl: `${base}/api/voice/twilio/preflight`, statusCallback: null },
      unset: "the console's headset check cannot run and agents cannot go available", what: "answers the console's headset check" }));
  } else for (const [key, label] of [["join-app", "Softphone app"], ["preflight-app", "Headset check app"]]) rows.push(row(key, label, "off", "Needs a working key first"));
  rows.push(listed ? await geoRow(client, input.outboundOn) : row("geo", "Geo permissions", "off", "Needs a working key first"));

  rows.push(...await receivedRows("twilio", e, now, { testCall: `Make a test call to a number pointed at ${PHONE}`,
    signatureFix: `Auth token wrong or rotated? Set TWILIO_AUTH_TOKEN to the account's current one ${where()}. Twilio signs the exact URL it calls, so BASE_URL must be that origin` },
    input.selfCheck));

  rows.push(backupsRow(e, await readBackupStamps(e.STORAGE_DIR)));
  rows.push(await engineRunning() ? row("engine", "Engine", "on", "Running on the server's environment") : row("engine", "Engine", "danger", "The engine is not running", "Start the engine"));
  return { checkedAt: now.toISOString(), rows };
}
