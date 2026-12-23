import { voiceUrl } from "@/lib/driver/paths";
import type { StartRecording } from "@/lib/driver/types";
import type { TelnyxApi } from "./api";

/**
 * An aborted start is `uncertain` and never re-sent; Telnyx's own `in-progress` callback then binds the recording by CallSid. 3 s stays inside the 10 s
 * executor lease beside the tick's other requests.
 */
export const RECORDING_START_TIMEOUT_MS = 3000;

/**
 * Records the CUSTOMER's call. `RecordingChannels=dual` puts the recorded call's own leg on channel 1 and everything they hear on channel 2, whoever
 * joined first; `<Conference record>` has no channel option. `RecordingTrack=both`: a single track would be mono. `PlayBeep=false`: the endpoint beeps
 * by default. `SendRecordingUrl=false`: a signed URL must never land in a receipt.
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
