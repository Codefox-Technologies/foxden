import { voiceUrl } from "@/lib/driver/paths";
import type { StartRecording } from "@/lib/driver/types";
import type { TelnyxApi } from "./api";

/**
 * The start's own timeout. Telnyx answers have taken 1.4–2+ s (slice 4), and an
 * aborted start is `uncertain` and never re-sent (RP-5); Telnyx's own
 * `in-progress` callback then binds the recording by CallSid (EX-17,
 * `correlateRecordingStart`). 3 s keeps it inside the 10 s executor lease beside
 * the tick's other requests.
 */
export const RECORDING_START_TIMEOUT_MS = 3000;

/**
 * Slice 5, profile B (DR G4): TeXML's "Request recording for a call",
 * `POST …/Calls/{CallSid}/Recordings.json` (OpenAPI `StartTeXMLCallRecording`,
 * https://developers.telnyx.com/api-reference/texml-rest-commands/request-recording-for-a-call)
 * on the CUSTOMER's CallSid, at the moment Twilio's start is sent (the customer
 * confirmed in the room; `lib/engine/recording.ts`).
 *
 *  - `RecordingChannels=dual`: "final audio file has the first leg on channel A,
 *    and the rest on channel B". The recorded call is the first leg, so channel
 *    1 is the customer and channel 2 everything they hear (agent, hold chime) —
 *    keyed to the call, not to who joined the conference first. This is why not
 *    `<Conference record>` (no channel option at all) or `<Dial record>` (does
 *    not apply to `<Conference>`).
 *  - `RecordingTrack=both`: a single track would be mono.
 *  - `PlayBeep=false`: the endpoint beeps by default; Twilio's start plays
 *    nothing. An inbound caller is told in words before the join while the
 *    call will be recorded (0079); outbound calls carry no notice (founder
 *    ruling).
 *  - `SendRecordingUrl=false`: the import asks the API for a fresh media link
 *    (it expires in ~10 min), so a signed URL never lands in a receipt.
 *  - Callbacks to Telnyx's recording-status route, `in-progress completed
 *    absent` (all three documented for this endpoint).
 *
 * The response's `sid` (a UUID) is the recording's id; the dispatcher refuses
 * anything else. No format parameter is documented here (`<Record>` has
 * `format`, this endpoint does not): the first real call shows whether the
 * media link is WAV — the import refuses anything else by name.
 */
export function startTelnyxRecording(api: TelnyxApi, accountSid: string, baseUrl: string): StartRecording {
  return async ({ accountSid: account, callSid, channels }) => {
    if (account !== accountSid) throw new Error("recording_account_mismatch");
    const rec = await api.postForm<{ sid?: unknown }>(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Calls/${encodeURIComponent(callSid)}/Recordings.json`, {
      RecordingChannels: channels === 2 ? "dual" : "single", RecordingTrack: "both", PlayBeep: "false",
      RecordingStatusCallback: voiceUrl(baseUrl, "recording-status", "telnyx"), RecordingStatusCallbackMethod: "POST",
      RecordingStatusCallbackEvent: "in-progress completed absent", SendRecordingUrl: "false" }, { timeoutMs: RECORDING_START_TIMEOUT_MS });
    return { recordingSid: typeof rec.sid === "string" ? rec.sid : "" };
  };
}
