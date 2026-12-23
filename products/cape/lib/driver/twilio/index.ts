import { twilioCredentials, type Env } from "@/lib/config/env";
import type { DriverConnection, VoiceDriver } from "@/lib/driver/types";
import { normalizePendingCallStatusReceipts } from "./call-observation";
import { normalizePendingConferenceReceipts } from "./conference-observation";
import { twilioDeviceCredentials } from "./device";
import { TWILIO_REQUEST_TIMEOUT_MS, TWILIO_SEND_BUDGETS, twilioMutations, twilioOutageProvider } from "./executor";
import { experimentHttpClient } from "./experiment-base";
import { twilioCountryPermission } from "./geo";
import { twilioInstruction } from "./instruction";
import { twilioOutageListing } from "./outage";
import { twilioReads } from "./reads";
import { twilioCallPrice, twilioTerminationPrices } from "./pricing";
import { twilioRecordingDelete, twilioRecordingDownload } from "./recording";
import { twilioRenderer } from "./render";
import { twilioRestClient } from "./rest-client";
import { TWILIO_TERMINAL_CALL_STATUSES } from "./statuses";
import { verifyWebhook } from "./webhook";
import { readRecordingStatus } from "./recording";

export const twilioDriver: VoiceDriver = {
  id: "twilio",
  isTerminalCallStatus: status => TWILIO_TERMINAL_CALL_STATUSES.includes(status),
  verify: verifyWebhook,
  render: twilioRenderer,
  instruction: twilioInstruction,
  ids: { call: value => /^CA[0-9a-fA-F]{32}$/.test(value), recording: value => /^RE[0-9a-fA-F]{32}$/.test(value) },
  readRecordingStatus,
  joinsAgents: true,
  holdsMembers: true,
  holdEvidence: "event",
  answersMenus: true,
  recordingDurationExact: true,
  // A capability is switched on only with its own real Twilio call as evidence. Until then the test seams
  // (`CAPE_TEST_ONLY_ASSUME_*`, refused in production) switch it on for the harness only.
  placesOutboundCalls: true,
  outboundJoinsWhileRinging: false,
  // A held caller must be cut off from the room before a consult; set `consultHoldMutes` only if a real call shows a
  // held caller still heard or was heard.
  isolatesHeldMember: { evidenceRef: "harness hold-isolation run, 14 Oct 2026 (Twilio): "
    + "A heard the caller's 1 kHz at 144 dB before Hold, "
    + "0/0 dB while held, 144 dB after Resume; channel 2 no agent for the hold (Twilio's own hold music). warm-transfer, warm-cancel and "
    + "three-way passed the same day", consultHoldMutes: false },
  consultsExternal: { evidenceRef: "harness warm-external run, 15 Oct 2026 (Twilio): held first (Twilio's hold event), "
    + "then dialled; A heard the outside party's 2 kHz at 141/143 dB and the caller's 1 kHz at 0 dB; channel 2 the hold music and 0/35, 0/37 "
    + "windows of 2 kHz through each consult; Back to caller ended the leg and A heard the caller (143 dB); Hand over made a completed "
    + "external-anchored transfer of the consult's leg, its 2 kHz on channel 2 in 19/40 windows; the caller's hang-up ended it (TX-1) with no "
    + "rescue though the outside leave (moderator_ended_conference) was applied first. Busy (failed refused, held until "
    + "Resume); no answer (failed no-answer 20 s after it rang, held until Resume)" },
  // The recordings list never reads `paused`: the update's own response is the proof (`proof: "response"`).
  recordingPause: { evidenceRef: "harness record-pause run, 14 Oct 2026 (Twilio): "
    + "verified by the update's response, the gap found in "
    + "the file as silence (8.9-25.8 s), resumed by her; record-pause-transfer passed the same day", proof: "response" },
  // Listen is the muted TwiML join; whisper and barge are participant updates. On a transfer, whisper can't drop to
  // listen on Twilio: the coached agent's browser leaves first, and Twilio ends the coach's call with it. That is
  // accepted, as nobody hears her.
  supervises: {
    listen: { evidenceRef: "harness supervise run, 14 Oct 2026, listen (Twilio): "
      + "lead heard caller 132 dB and A 136 dB, A heard the lead 0 dB; 2900 Hz on channel 2 in 0/27 windows; "
      + "banner \"Call harness lead is listening to this call\"" },
    whisper: { evidenceRef: "harness supervise run, 14 Oct 2026, whisper (Twilio): "
      + "A heard the lead 127 dB; 2900 Hz on channel 2 in 0/27 windows; banner \"Call harness lead is coaching "
      + "you\". Founder ruling 15 Oct: the transfer stretch ends monitoring (Twilio ends a coach's call with her coachee's), fails safe" },
    barge: { evidenceRef: "harness supervise run, 14 Oct 2026, barge (Twilio): "
      + "A heard the lead 128 dB; 2900 Hz on channel 2 in 13/28 windows; banner \"Call harness lead joined the call\"" },
  },
};

/**
 * `null` when the instance has no Twilio credentials. The REST client never retries on its own (a retried mutation is
 * a second submission the executor did not fence) and times out at 2 s. Its host is the account region's, never the
 * conference region's or the browser edge's.
 */
export function connectTwilio(e: Env): DriverConnection | null {
  const creds = twilioCredentials(e);
  if (!creds) return null;
  const client = twilioRestClient(creds.apiKeySid, creds.apiKeySecret, { accountSid: creds.accountSid, autoRetry: false, timeout: TWILIO_REQUEST_TIMEOUT_MS,
    ...experimentHttpClient(e.CAPE_TWILIO_API_BASE, TWILIO_REQUEST_TIMEOUT_MS) }, creds.region);
  const joinApp = e.TWILIO_TWIML_APP_SID ?? null;
  return {
    driver: "twilio",
    scope: creds.accountSid,
    region: creds.conferenceRegion,
    mutations: twilioMutations(client, { accountSid: creds.accountSid, baseUrl: e.BASE_URL, region: creds.conferenceRegion ?? undefined,
      byocTrunkSid: creds.byocTrunkSid ?? undefined }),
    sendBudgets: TWILIO_SEND_BUDGETS,
    reads: twilioReads(client, creds.accountSid),
    downloadRecording: twilioRecordingDownload({ apiKeySid: creds.apiKeySid, apiKeySecret: creds.apiKeySecret, region: creds.region }),
    deleteRecording: twilioRecordingDelete(client, creds.accountSid),
    outage: twilioOutageListing(twilioOutageProvider(client, creds.accountSid)),
    callPrice: twilioCallPrice(client),
    // A price list is no mutation and not on the tick: its own client, with a longer timeout than the engine's 2 s.
    terminationPrices: twilioTerminationPrices(twilioRestClient(creds.apiKeySid, creds.apiKeySecret, { accountSid: creds.accountSid, autoRetry: false, timeout: 10_000 }, creds.region)),
    countryPermission: twilioCountryPermission(twilioRestClient(creds.apiKeySid, creds.apiKeySecret, { accountSid: creds.accountSid, autoRetry: false,
      timeout: 10_000, ...experimentHttpClient(e.CAPE_TWILIO_API_BASE, 10_000) }, creds.region)),
    joinApp,
    deviceCredentials: joinApp ? twilioDeviceCredentials({ accountSid: creds.accountSid, apiKeySid: creds.apiKeySid, apiKeySecret: creds.apiKeySecret,
      twimlAppSid: joinApp, preflightAppSid: e.TWILIO_PREFLIGHT_APP_SID ?? null, edge: creds.sdkEdge, region: creds.region }) : null,
    async normalizePending(each) {
      await normalizePendingConferenceReceipts(creds.accountSid, each);
      await normalizePendingCallStatusReceipts(creds.accountSid, each);
    },
  };
}
