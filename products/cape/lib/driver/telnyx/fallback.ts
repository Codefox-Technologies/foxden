import { telnyxVoice } from "./voice";
import { FALLBACK_APOLOGY } from "@/lib/driver/fallback-text";
import { voiceUrl } from "@/lib/driver/paths";
import { escapeXml } from "@/lib/driver/xml";

/**
 * The Telnyx outage fallback (`00` §2.4, `05` OB-10; DR G5): the documents the
 * TeXML application's **voice fallback URL** serves when our voice URL fails.
 * Telnyx fetches the fallback "if an error response is received from your
 * Voice URL" (support.telnyx.com, "Configuring Call Control/TeXML
 * Applications"); whether a timeout or a black-holed request also falls back,
 * and how fast, is TX-E3 and unconfirmed.
 *
 * Where they live (stage 6 B4): **Telnyx Media Storage** files, `cape-hangup.xml`
 * and `cape-fallback.xml` — hosted by Telnyx, outside our failure domain, and
 * written with `POST/PUT /v2/media` by Settings → Provider's "Outage documents"
 * row (sha256 read back, kept 20 years), the app's `voice_fallback_url` the
 * fallback's Media Storage URL (`lib/provider/telnyx/plan.ts`). Portal TeXML
 * Bins, the first plan, have no API. Whether Telnyx's fetcher serves a Media
 * Storage URL as the fallback on a real call is TX-E2, which the `outage`
 * harness scenario proves; the documents stay host-agnostic (any HTTPS host
 * outside this box answering the app's POST with a static body), so the hangup
 * URL is a parameter.
 *
 * As on Twilio:
 *  - `<Record>` has an explicit `action` naming the SECOND document, whose
 *    whole body is `<Hangup/>`, so the apology is never replayed;
 *  - its recording-status callback names our endpoint with `outage=1`. During
 *    the outage it fails, which is expected: recovery lists the provider's
 *    recordings (`lib/driver/telnyx/outage.ts`); it names no segment, so it
 *    can never bind onto one of our own voicemails.
 *  - one mono WAV (`channels="single" format="wav"`), the only shape outage
 *    recovery imports — TeXML's defaults (dual, mp3) would be skipped.
 */
export function hangupDocument(): string {
  return [`<?xml version="1.0" encoding="UTF-8"?>`, `<Response>`, `  <Hangup/>`, `</Response>`].join("\n");
}

export function fallbackDocument(args: { baseUrl: string; hangupUrl: string }): string {
  let hangup: URL;
  try { hangup = new URL(args.hangupUrl); } catch { throw new Error("fallback_hangup_url_invalid"); }
  // It must survive our outage: never on our own host, never in the clear.
  if (hangup.protocol !== "https:" || hangup.host === new URL(args.baseUrl).host) throw new Error("fallback_hangup_url_invalid");
  const record = [
    `maxLength="120"`, `timeout="5"`, `playBeep="true"`, `trim="trim-silence"`, `channels="single"`, `format="wav"`,
    `action="${escapeXml(args.hangupUrl)}"`, `method="POST"`,
    `recordingStatusCallback="${escapeXml(`${voiceUrl(args.baseUrl, "recording-status", "telnyx")}?outage=1`)}"`,
    `recordingStatusCallbackMethod="POST"`, `recordingStatusCallbackEvent="completed"`,
  ].join(" ");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Response>`,
    `  <Say voice="${escapeXml(telnyxVoice())}">${escapeXml(FALLBACK_APOLOGY)}</Say>`,
    `  <Record ${record}/>`,
    `  <Hangup/>`,
    `</Response>`,
  ].join("\n");
}
