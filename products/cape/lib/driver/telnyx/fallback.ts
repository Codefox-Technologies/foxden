import { telnyxVoice } from "./voice";
import { FALLBACK_APOLOGY } from "@/lib/driver/fallback-text";
import { voiceUrl } from "@/lib/driver/paths";
import { escapeXml } from "@/lib/driver/xml";

/**
 * The documents the TeXML application's voice fallback URL serves when our voice URL fails, hosted by Telnyx, outside our failure domain. `<Record>`
 * names the second document as its `action`, whose whole body is `<Hangup/>`, so the apology is never replayed. Its recording-status callback
 * (`outage=1`) names no segment, so it can never bind onto one of our own voicemails. One mono WAV is the only shape outage recovery imports:
 * TeXML's defaults (dual, mp3) would be skipped.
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
