import { FALLBACK_APOLOGY } from "@/lib/driver/fallback-text";
import { escapeXml } from "./twiml";

/**
 * The number's voice fallback document (`00` §2.4 application outage; `05`
 * OB-10, D5, GA-1): served by a Twilio TwiML Bin, outside our failure domain,
 * when our voice URL fails or times out. Apology, then voicemail recorded at
 * Twilio; `lib/recording/outage.ts` imports it on recovery with an `outage` flag.
 *
 * Two details that are the whole difference between this and a loop:
 *  - `<Record>` needs an explicit `action`: without one Twilio re-requests the
 *    current document and plays the apology again. The action is a SECOND Bin
 *    whose whole document is `<Hangup/>` (`hangupBinDocument`), so the call
 *    ends once the message is left. (A first version pointed the action at this
 *    same Bin with a Mustache `{{#RecordingSid}}` section in front of `<Say>`;
 *    Twilio's Bin validator rejects text inside `<Response>`,.)
 *    A `<Record>` that captured nothing skips its action and reaches the
 *    trailing `<Hangup/>`.
 *  - The recording-status callback names our endpoint with `outage=1`. During
 *    the outage it fails, which is expected: recovery lists the provider's
 *    recordings instead. It never names a segment, so it can never be bound
 *    onto one of our own voicemails.
 *
 * Proven on the spike: web down (502 in 562 ms) → this Bin in
 * 45 ms → a 5 s mono voicemail → imported on the next recovery pass.
 *
 * Nothing here calls Twilio: the operator pastes this into the Bin (Settings → Provider → Outage message, or
 * `scripts/twilio-fallback-bins.ts`), and Cape sets the Bin's URL on its numbers (`lib/provider/twilio/fallback.ts`).
 */
export { FALLBACK_APOLOGY } from "@/lib/driver/fallback-text";

/** A TwiML Bin's URL — also how Settings → Provider tells whether a number's voice fallback is one (`lib/provider/twilio/numbers.ts`). */
export const FALLBACK_BIN_URL = /^https:\/\/handler\.twilio\.com\/twiml\/EH[0-9a-fA-F]{32}$/;

/** The action Bin: the call ends once the caller has left a message. */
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
