import type { Env } from "@/lib/config/env";
import { providerTelnyx } from "@/lib/config/provider";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import type { DriverConnection, VoiceDriver } from "@/lib/driver/types";
import { telnyxApi } from "./api";
import { agentJoinUrl, telnyxDeviceCredentials } from "./device";
import { TELNYX_SEND_BUDGETS, telnyxMutations } from "./executor";
import { readTelnyxRecordingStatus, TELNYX_TERMINAL_CALL_STATUSES, telnyxCallStatusReader, telnyxConferenceReader, telnyxIds } from "./fields";
import { telnyxInstruction } from "./instruction";
import { telnyxOutageListing } from "./outage";
import { telnyxReads } from "./reads";
import { telnyxRecordingDelete, telnyxRecordingDownload } from "./recording";
import { telnyxRenderer } from "./render";
import { verifyTelnyxWebhook } from "./verify";

/**
 * The Telnyx driver on TeXML. TeXML has no `<Client>`, so the agent's browser places a call on the credential connection, which parks it and fetches
 * TeXML from `/api/voice/telnyx/agent-join`. So `joinApp` is that connection's id: the one connection a verified agent-join fetch may name.
 */
export const telnyxDriver: VoiceDriver = {
  id: "telnyx",
  isTerminalCallStatus: status => TELNYX_TERMINAL_CALL_STATUSES.includes(status),
  verify: verifyTelnyxWebhook,
  render: telnyxRenderer,
  instruction: telnyxInstruction,
  ids: { call: value => telnyxIds.call(value), recording: value => telnyxIds.uuid(value) },
  readRecordingStatus: readTelnyxRecordingStatus,
  // The browser leg joins through the credential connection's parked-call fetch.
  joinsAgents: true,
  // Proven by reading the participant back: Telnyx sends no hold event.
  holdsMembers: true,
  holdEvidence: "read-after-write",
  answersMenus: true,
  recordingDurationExact: false,
  placesOutboundCalls: true,
  outboundJoinsWhileRinging: true,
  // A held caller is cut off from the room, so the consult hold needs no `Muted=true`.
  isolatesHeldMember: { evidenceRef: "harness hold-isolation run, 15 Oct 2026 (Telnyx): "
    + "A heard the caller's 1 kHz at 110 dB before Hold, 0/0 dB while held, 110 dB after Resume; channel 2 chime, no agent for the hold. "
    + "warm-transfer, warm-cancel and three-way passed the same day",
    consultHoldMutes: false },
  consultsExternal: { evidenceRef: "harness warm-external run, 15 Oct 2026 (Telnyx): held first (span consult), then "
    + "dialled; rang 1.6 s, answered 0.9 s later; A heard the outside party's 2 kHz at 97 dB and the caller's 1 kHz at 0 dB, twice; channel 2 "
    + "the chime and 0/43, 0/44 windows of 2 kHz through each consult; Back to caller ended the leg and A heard the caller (110 dB); Hand "
    + "over made a completed external-anchored transfer of the consult's leg, its 2 kHz on channel 2 in 29/40 windows, and the leg ended with "
    + "the caller's hang-up (TX-1), no rescue. Busy (failed refused, the caller held until Resume); no answer "
    + "(failed no-answer 20 s after it rang, the caller held until Resume)" },
  // The call's recordings list never shows a running recording, so the update's own response is the proof (`proof:
  // "response"`), as on Twilio.
  recordingPause: { evidenceRef: "harness record-pause run, 15 Oct 2026 (Telnyx): "
    + "verified by the update's response, resumed by her; a second Status=paused answered 200 `paused`. "
    + "record-pause-transfer (kept paused through the transfer, gap "
    + "11.0-32.8 s found in the file, resumed by B) and record-pause-limit (2 prompts, never resumed, closed "
    + "call-ended, gap to the end) passed the same day", proof: "response" },
  // Each mode has its own real-call evidence of who hears whom.
  supervises: {
    listen: { evidenceRef: "harness supervise run, 15 Oct 2026, listen (Telnyx): "
      + "lead heard caller 110 dB and A 96 dB, A heard the lead 0 dB; 2900 Hz on channel 2 in 0/27 windows; banner \"Call harness lead is listening to this call\"" },
    whisper: { evidenceRef: "harness supervise run, 15 Oct 2026, whisper (Telnyx): A heard the lead 84 dB; "
      + "2900 Hz on channel 2 in 0/28 windows; banner \"Call harness lead is coaching you — the caller can’t hear Call harness lead\". "
      + "supervise-transfer: dropped to listen on the transfer, 2900 Hz on channel 2 in 0/27 windows of the transfer "
      + "and 0/33 with B, B heard the lead 0 dB" },
    barge: { evidenceRef: "harness supervise run, 15 Oct 2026, barge (Telnyx): A heard the lead 83 dB; "
      + "2900 Hz on channel 2 in 20/27 windows; banner \"Call harness lead joined the call\"" },
  },
};

/** Null without the full Telnyx set and the account id. */
export function connectTelnyx(e: Env): DriverConnection | null {
  const { credentials: creds, accountSid: account } = providerTelnyx(e);
  if (!creds || !account) return null;
  const api = telnyxApi({ apiKey: creds.apiKey, base: e.CAPE_TELNYX_API_BASE });
  return {
    driver: "telnyx",
    scope: account,
    // TeXML's `<Conference>` has no region attribute; Telnyx anchors media itself.
    region: null,
    mutations: telnyxMutations(api, account, e.BASE_URL, creds.texmlAppId),
    sendBudgets: TELNYX_SEND_BUDGETS,
    reads: telnyxReads(api, account, creds.texmlAppId, creds.connectionId),
    downloadRecording: telnyxRecordingDownload(telnyxApi({ apiKey: creds.apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 10_000 }), account),
    deleteRecording: telnyxRecordingDelete(telnyxApi({ apiKey: creds.apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 10_000 }), account),
    outage: telnyxOutageListing(telnyxApi({ apiKey: creds.apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 10_000 }), account, creds.texmlAppId, e.BASE_URL),
    joinApp: creds.connectionId,
    deviceCredentials: telnyxDeviceCredentials(telnyxApi({ apiKey: creds.apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 5000 }), creds.connectionId,
      agentJoinUrl(e.BASE_URL)),
    async normalizePending(each) {
      // Receipts stranded between intake and normalization.
      await normalizePendingConference(telnyxConferenceReader([creds.texmlAppId, creds.connectionId]), each);
      await normalizePendingCallStatus(telnyxCallStatusReader([creds.texmlAppId, creds.connectionId]), each);
    },
  };
}
