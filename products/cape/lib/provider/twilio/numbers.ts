import type twilio from "twilio";
import { twilioCredentials, type Env } from "@/lib/config/env";
import { experimentHttpClient } from "@/lib/driver/twilio/experiment-base";
import { FALLBACK_BIN_URL } from "@/lib/driver/twilio/fallback-bin";
import { twilioRestClient } from "@/lib/driver/twilio/rest-client";
import { AttachNotApplied } from "../not-applied";

/**
 * Numbers on a Twilio instance (the open-source install's step 2): the account's
 * Incoming Phone Numbers, and pointing one at this Cape — the Twilio twin of
 * `../telnyx/numbers.ts`, with the same rules.
 *
 *  - **Point** is `POST IncomingPhoneNumbers/{sid}` with Cape's voice URL and
 *    status callback (both POST), proven by fetching the number back, never by
 *    the 2xx. A number already pointed here is left alone (nothing is sent).
 *  - A number **pointed elsewhere** — another voice URL, a TwiML App
 *    (`voice_application_sid`) or a SIP trunk (`trunk_sid`), either of which
 *    makes Twilio ignore the voice URL — moves only when the admin said "move
 *    it"; moving clears the App and the trunk so the voice URL is what rings.
 *    A number with no voice URL, or Twilio's own demo URL (what a freshly
 *    bought number carries), is free.
 *  - **The voice fallback is the outage message's TwiML Bin** (`./fallback.ts`).
 *    Once Settings → Provider has saved it, pointing a number
 *    also sets its voice fallback to that Bin (POST), read back like the rest.
 *    The Bin lives at Twilio, outside Cape's failure domain; Cape only names
 *    it. With none saved, the fallback is left as it is and shown (`fallback`).
 *
 * The REST client is the driver's (`connectTwilio`'s shape: the API key pair,
 * no automatic retry, the `CAPE_TWILIO_API_BASE` test seam, the account region's
 * host whatever the process environment says), with the setup timeout Telnyx's
 * setup client uses.
 */
type Client = ReturnType<typeof twilio>;
type Instance = Awaited<ReturnType<Client["incomingPhoneNumbers"]["list"]>>[number];
const SETUP_TIMEOUT_MS = 10_000;
const LIST_LIMIT = 250;
const DEMO_URL = /^https?:\/\/demo\.twilio\.com\//;

export interface TwilioNumber {
  sid: string; e164: string; friendlyName: string | null;
  voiceUrl: string | null; voiceMethod: string | null; statusCallback: string | null; statusCallbackMethod: string | null;
  voiceApplicationSid: string | null; trunkSid: string | null; voiceFallbackUrl: string | null; voiceFallbackMethod: string | null;
}
/** What a number pointed at Cape carries. `fallbackUrl`: the saved outage Bin (`./fallback.ts`), set too when named. */
export interface CapeWebhooks { voiceUrl: string; statusCallback: string; fallbackUrl?: string | null }

/** The setup client on the instance's own credentials, or null when it has none. */
export function twilioSetupClient(e: Env): { client: Client; accountSid: string } | null {
  const creds = twilioCredentials(e);
  if (!creds) return null;
  return { accountSid: creds.accountSid, client: twilioRestClient(creds.apiKeySid, creds.apiKeySecret, { accountSid: creds.accountSid, autoRetry: false,
    timeout: SETUP_TIMEOUT_MS, ...experimentHttpClient(e.CAPE_TWILIO_API_BASE, SETUP_TIMEOUT_MS) }, creds.region) };
}

/** Where Twilio sends this Cape's calls: the routes under `app/api/voice/twilio/`, on BASE_URL (what the driver signs and is signed against). */
export function capeWebhooks(baseUrl: string): CapeWebhooks {
  const base = baseUrl.replace(/\/$/, "");
  return { voiceUrl: `${base}/api/voice/twilio/incoming`, statusCallback: `${base}/api/voice/twilio/call-status` };
}

const blank = (value: string | null | undefined) => value ? value : null;
function view(n: Instance): TwilioNumber {
  return { sid: n.sid, e164: n.phoneNumber, friendlyName: blank(n.friendlyName), voiceUrl: blank(n.voiceUrl), voiceMethod: blank(n.voiceMethod),
    statusCallback: blank(n.statusCallback), statusCallbackMethod: blank(n.statusCallbackMethod), voiceApplicationSid: blank(n.voiceApplicationSid),
    trunkSid: blank(n.trunkSid), voiceFallbackUrl: blank(n.voiceFallbackUrl), voiceFallbackMethod: blank(n.voiceFallbackMethod) };
}

/**
 * Whether `url` is Cape's `canonical` route or its bare alias. Every `/api/voice/twilio/<route>` has a legacy twin at
 * `/api/voice/<route>` serving the same handler (`app/api/voice/incoming/route.ts` …): the live number and its TwiML
 * Bins predate the driver paths and still point there. A number on the alias is on Cape — not "elsewhere", and not
 * something to move.
 */
export function isCapeUrl(url: string | null, canonical: string): boolean {
  return url === canonical || url === canonical.replace("/api/voice/twilio/", "/api/voice/");
}

/** Where a number's calls go now: here, nowhere yet, or somewhere else (and where). */
export type Target = { kind: "cape" } | { kind: "free" } | { kind: "elsewhere"; voiceUrl: string | null; voiceApplicationSid: string | null; trunkSid: string | null };
export function targetOf(n: TwilioNumber, want: CapeWebhooks): Target {
  if (n.voiceApplicationSid || n.trunkSid) return { kind: "elsewhere", voiceUrl: n.voiceUrl, voiceApplicationSid: n.voiceApplicationSid, trunkSid: n.trunkSid };
  if (isCapeUrl(n.voiceUrl, want.voiceUrl)) return { kind: "cape" };
  if (!n.voiceUrl || DEMO_URL.test(n.voiceUrl)) return { kind: "free" };
  return { kind: "elsewhere", voiceUrl: n.voiceUrl, voiceApplicationSid: null, trunkSid: null };
}

/** The number's voice fallback, as the screen words it: Cape's precondition is a TwiML Bin. */
export function fallbackOf(n: TwilioNumber): { url: string | null; bin: boolean } {
  return { url: n.voiceFallbackUrl, bin: !!n.voiceFallbackUrl && FALLBACK_BIN_URL.test(n.voiceFallbackUrl) };
}

/**
 * Everything Cape needs set: its two URLs (or their aliases), both POST, and no App or trunk in front of them. A number
 * whose voice URL is Cape's but whose status callback is not still rings here, yet every hang-up on it waits out its
 * 60 s deadline (PRODUCT.md) — so the list says so, and Re-check sets it.
 */
export function pointedHere(n: TwilioNumber, want: CapeWebhooks): boolean {
  return isCapeUrl(n.voiceUrl, want.voiceUrl) && n.voiceMethod?.toUpperCase() === "POST" && isCapeUrl(n.statusCallback, want.statusCallback)
    && n.statusCallbackMethod?.toUpperCase() === "POST" && !n.voiceApplicationSid && !n.trunkSid;
}

/** The number's voice fallback is the saved outage Bin, POST; true when none is saved (nothing is asked of it). */
export function fallbackHere(n: TwilioNumber, want: CapeWebhooks): boolean {
  return !want.fallbackUrl || (n.voiceFallbackUrl === want.fallbackUrl && (n.voiceFallbackMethod ?? "POST").toUpperCase() === "POST");
}

export async function listTwilioNumbers(client: Client): Promise<TwilioNumber[]> {
  return (await client.incomingPhoneNumbers.list({ limit: LIST_LIMIT })).map(view);
}

/** One account number by its PN sid, or null for Twilio's 404. */
export async function readTwilioNumber(client: Client, sid: string): Promise<TwilioNumber | null> {
  try { return view(await client.incomingPhoneNumbers(sid).fetch()); }
  catch (error) { if (statusOf(error) === 404) return null; throw error; }
}

export type PointResult =
  | { status: "attached" | "already"; number: TwilioNumber; from: Target }
  | { status: "refused"; code: "number_points_elsewhere"; voiceUrl: string | null; voiceApplicationSid: string | null; trunkSid: string | null };

/**
 * Point one account number (as just read) at Cape, and give it the saved outage Bin as its voice fallback when
 * `want` names one, in one request, read back. Throws when Twilio answers 2xx but the number does not read back so.
 */
export async function pointTwilioNumber(client: Client, number: TwilioNumber, want: CapeWebhooks, move: boolean): Promise<PointResult> {
  const from = targetOf(number, want);
  if (from.kind === "elsewhere" && !move) return { status: "refused", code: "number_points_elsewhere", voiceUrl: from.voiceUrl,
    voiceApplicationSid: from.voiceApplicationSid, trunkSid: from.trunkSid };
  const fallback = fallbackHere(number, want);
  if (pointedHere(number, want) && fallback) return { status: "already", number, from };
  await client.incomingPhoneNumbers(number.sid).update({ voiceUrl: want.voiceUrl, voiceMethod: "POST", statusCallback: want.statusCallback,
    statusCallbackMethod: "POST", ...(number.voiceApplicationSid ? { voiceApplicationSid: "" } : {}), ...(number.trunkSid ? { trunkSid: "" } : {}),
    ...(fallback ? {} : { voiceFallbackUrl: want.fallbackUrl!, voiceFallbackMethod: "POST" }) });
  const after = await readTwilioNumber(client, number.sid);
  if (!after || !pointedHere(after, want))
    throw new AttachNotApplied("number_point_read_back", number.e164, after?.voiceApplicationSid ?? after?.trunkSid ?? after?.voiceUrl ?? "(none)", "this Cape");
  if (!fallbackHere(after, want)) throw new AttachNotApplied("number_point_read_back", number.e164, after.voiceFallbackUrl ?? "(no voice fallback)", want.fallbackUrl!);
  return { status: "attached", number: after, from };
}

const statusOf = (error: unknown) => typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;

/**
 * What a failed Twilio call means to the admin: the server's key refused (a
 * 401/403 RestException — wrong, revoked or restricted), or Twilio not answering
 * (a 5xx, or the request never landing: a Node network error's `E…` code).
 * Anything else — a read-back that did not match, a database error — is not
 * Twilio's answer and is thrown on.
 */
export function twilioRefusal(error: unknown): Response | null {
  const status = statusOf(error);
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const answer = (refusal: string, http: number) => Response.json({ code: refusal }, { status: http, headers: { "cache-control": "no-store" } });
  if (status === 401 || status === 403) return answer("twilio_credentials_refused", 409);
  if ((typeof status === "number" && status >= 500) || (status === undefined && typeof code === "string" && /^E[A-Z_]+$/.test(code))) return answer("twilio_unavailable", 502);
  return null;
}
