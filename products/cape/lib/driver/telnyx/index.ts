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
 * The Telnyx driver on TeXML (DR §3.1; slice 1 intake, slice 2 this):
 * Ed25519-signed form webhooks (`./verify.ts`, used by the routes under
 * `app/api/voice/telnyx/`), TeXML documents, the TeXML REST API.
 *
 * What an instance on Telnyx does (`CAPE_VOICE_DRIVER=telnyx`): inbound calls
 * to a Telnyx number wait in the interaction's conference when the line is
 * staffed (MW-2; `joinsAgents` is true since slice 3) and go to voicemail
 * otherwise, exactly as on Twilio (slice 2). When the app is down, the TeXML
 * app's fallback URL answers (`./fallback.ts`), and
 * outage recovery finds those voicemails through `outage`.
 *
 * Slice 3, the agent's browser leg (G1: TeXML has no `<Client>`; option A):
 * the console's `@telnyx/webrtc` client logs in with a per-session telephony
 * credential on the "Cape agents" credential connection (`./device.ts`) and
 * places a call carrying its join token in the `X-Cape-Join` SIP header. That
 * connection parks outbound calls and fetches TeXML for them from
 * `/api/voice/telnyx/agent-join` (`outbound.call_parking_enabled` +
 * `webhook_api_version: "texml"`, set by `scripts/telnyx-setup.ts`), which
 * answers with the join document exactly as Twilio's TwiML App path does. So
 * `joinApp` is the credential connection's id: the one connection a verified
 * agent-join fetch may name.
 *
 * Slice 4: participant hold with our own hold music (`./hold-audio.ts`,
 * served at `/api/voice/telnyx/hold-music`), effected on read-after-write
 * evidence (G2); the DTMF menu as a TeXML `<Gather>` posting to
 * `/api/voice/telnyx/menu`; max wait's redirect is slice 2's Calls update,
 * effected by `recording.capturing` (G3).
 */
export const telnyxDriver: VoiceDriver = {
  id: "telnyx",
  isTerminalCallStatus: status => TELNYX_TERMINAL_CALL_STATUSES.includes(status),
  verify: verifyTelnyxWebhook,
  render: telnyxRenderer,
  instruction: telnyxInstruction,
  ids: { call: value => telnyxIds.call(value), recording: value => telnyxIds.uuid(value) },
  readRecordingStatus: readTelnyxRecordingStatus,
  // Slice 3: the browser leg joins through the credential connection's parked-call fetch (G1 option A).
  joinsAgents: true,
  // Slice 4: TeXML Participants update `Hold` + our `HoldUrl` (`./executor.ts`), proven by
  // reading the participant back (G2: Telnyx sends no hold event); the `<Gather>` menu (`./render.ts`).
  holdsMembers: true,
  holdEvidence: "read-after-write",
  answersMenus: true,
  recordingDurationExact: false,
  // Plan 03 P1: an outbound call — the agent first, then the customer by Participants create (`./originate.ts`).
  placesOutboundCalls: true,
  // Stage 5c: plan 04 Phase 0 spike item 1, the `hold-isolation` hear-matrix on Telnyx (telnyx-recheck, spike
  // at `b3b052fb6`): a held caller is cut off from the room, so the consult hold needs no `Muted=true`.
  isolatesHeldMember: { evidenceRef: "harness hold-isolation run, 15 Oct 2026 (Telnyx): "
    + "A heard the caller's 1 kHz at 110 dB before Hold, 0/0 dB while held, 110 dB after Resume; channel 2 chime, no agent for the hold. "
    + "warm-transfer, warm-cancel and three-way passed the same day",
    consultHoldMutes: false },
  // Stage 5f: consult an outside number — its own runs (spike at `d5a732dd4`, the test callee as the outside
  // party): warm-external (answer, Back to caller, Hand over), warm-external-busy, warm-external-no-answer.
  consultsExternal: { evidenceRef: "harness warm-external run, 15 Oct 2026 (Telnyx): held first (span consult), then "
    + "dialled; rang 1.6 s, answered 0.9 s later; A heard the outside party's 2 kHz at 97 dB and the caller's 1 kHz at 0 dB, twice; channel 2 "
    + "the chime and 0/43, 0/44 windows of 2 kHz through each consult; Back to caller ended the leg and A heard the caller (110 dB); Hand "
    + "over made a completed external-anchored transfer of the consult's leg, its 2 kHz on channel 2 in 29/40 windows, and the leg ended with "
    + "the caller's hang-up (TX-1), no rescue. Busy (failed refused, the caller held until Resume); no answer "
    + "(failed no-answer 20 s after it rang, the caller held until Resume)" },
  // Stage 5d: Pause recording. spike-04 put the pause in the file as silence and Telnyx
  // answered each update 200 with the new `status`, but the call's recordings list never shows a running recording at all,
  // so the update's own response is the proof (`proof: "response"`, ruled as Twilio). ON since its runs.
  recordingPause: { evidenceRef: "harness record-pause run, 15 Oct 2026 (Telnyx): "
    + "verified by the update's response, resumed by her; a second Status=paused answered 200 `paused`. "
    + "record-pause-transfer (kept paused through the transfer, gap "
    + "11.0-32.8 s found in the file, resumed by B) and record-pause-limit (2 prompts, never resumed, closed "
    + "call-ended, gap to the end) passed the same day", proof: "response" },
  // Stage 5e: each mode on its own hear-matrix (`05` v3 SV-2), from the harness's `supervise` on Telnyx (telnyx-recheck,
  // spike at `fe7cf763e`), and whisper's transfer stretch from `supervise-transfer` the same day (REVIEW-3's
  // rule): whispering, A transferred to B, the lead dropped to listen, the caller never heard her and B did not either.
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

/** The worker's credentialled half; null without the full Telnyx set and the account id (the refusing default). Stage 6 B1:
 * the set the worker bound at boot — the environment's, or the one saved in Settings → Provider (`lib/config/provider.ts`). */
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
    // Slice 3: the credential connection the browser leg is placed on; mints can take a few API round trips.
    joinApp: creds.connectionId,
    deviceCredentials: telnyxDeviceCredentials(telnyxApi({ apiKey: creds.apiKey, base: e.CAPE_TELNYX_API_BASE, timeoutMs: 5000 }), creds.connectionId,
      agentJoinUrl(e.BASE_URL)),
    async normalizePending(each) {
      // DV B1/C6's missing sweep: Telnyx receipts stranded between intake and normalization.
      await normalizePendingConference(telnyxConferenceReader([creds.texmlAppId, creds.connectionId]), each);
      await normalizePendingCallStatus(telnyxCallStatusReader([creds.texmlAppId, creds.connectionId]), each);
    },
  };
}
