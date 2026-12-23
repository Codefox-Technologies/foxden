import { FALLBACK_APOLOGY } from "@/lib/driver/fallback-text";
import { escapeXml } from "./twiml";

/**
 * The number's voice fallback document, served by a TwiML Bin outside our failure domain. `<Record>` needs an
 * explicit `action`: without one Twilio re-requests the document and plays the apology again. It is a second Bin
 * holding only `<Hangup/>`, as Twilio's validator rejects a conditional inside `<Response>`. The recording-status
 * callback (`outage=1`) names no segment, so it can never bind onto one of our own voicemails; it fails during the
 * outage, and recovery lists the provider's recordings instead.
 */

export const FALLBACK_BIN_URL = /^https:\/\/handler\.twilio\.com\/twiml\/EH[0-9a-fA-F]{32}$/;

export function hangupBinDocument(): string {
  return [`<?xml version="1.0" encoding="UTF-8"?>`, `<Response>`, `  <Hangup/>`, `</Response>`].join("\n");
}

export function fallbackBinDocument(args: { baseUrl: string; hangupBinUrl: string }): string {
  const base = args.baseUrl.replace(/\/$/, "");
  if (!FALLBACK_BIN_URL.test(args.hangupBinUrl)) throw new Error("fallback_bin_url_invalid");
  const record = [
    `maxLength="120"`, `timeout="5"`, `playBeep="true"`, `trim="trim-silence"`,
    `action="${escapeXml(args.hangupBinUrl)}"`, `method="POST"`,
    `recordingStatusCallback="${escapeXml(`${base}/api/voice/recording-status?outage=1`)}"`,
    `recordingStatusCallbackMethod="POST"`, `recordingStatusCallbackEvent="completed absent"`,
  ].join(" ");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Response>`,
    `  <Say>${escapeXml(FALLBACK_APOLOGY)}</Say>`,
    `  <Record ${record}/>`,
    `  <Hangup/>`,
    `</Response>`,
  ].join("\n");
}
