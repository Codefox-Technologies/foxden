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

/** The Twilio driver: TwiML documents, HMAC-SHA1 webhooks (`./webhook.ts`,
 * used by the routes under `app/api/voice/twilio/`), the REST API. */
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
  // Twilio parity (the founder): Telnyx stays the main line and Twilio becomes a full second one. Every
  // capability below is BUILT here and refused until its own real Twilio call proves it (PRODUCT.md rule 4), exactly as on
  // Telnyx; each flips alone, in a commit citing its passing run (owed in EC-plan/QUEUE.md's real-call debt). Until then
  // the spike's test seams (`CAPE_TEST_ONLY_ASSUME_*`, refused in production) switch them on for the harness only.
  //
  // Plan 03 P1: the customer dialled into the agent's room (`./conference.ts` `outboundCustomerParams`). Proven by the
  // harness's `dial-answer` on Twilio: placed, answered (Twilio's
  // `answered` status), recorded on both channels, wrapped. Busy and no-answer against the test callee (tw-callee):
  // busy (SIP 486) and no-answer (SIP 487), each classified by its CallStatus.
  placesOutboundCalls: true,
  // Stage 5c: a consult holds the caller with the participant `hold` Twilio documents as cutting a member off the room;
  // the `hold-isolation` hear-matrix on Twilio is what proves it. Its call ids go here (and `consultHoldMutes: true`, with
  // the hold + mute run's ids, only if a held caller still heard or was heard).
  isolatesHeldMember: { evidenceRef: "harness hold-isolation run, 14 Oct 2026 (Twilio): "
    + "A heard the caller's 1 kHz at 144 dB before Hold, "
    + "0/0 dB while held, 144 dB after Resume; channel 2 no agent for the hold (Twilio's own hold music). warm-transfer, warm-cancel and "
    + "three-way passed the same day", consultHoldMutes: false },
  // Stage 5f: consult an outside number — its own runs (spike at `d71e1d9bd`, the test callee as the outside
  // party): warm-external (answer, Back to caller, Hand over), warm-external-busy, warm-external-no-answer.
  consultsExternal: { evidenceRef: "harness warm-external run, 15 Oct 2026 (Twilio): held first (Twilio's hold event), "
    + "then dialled; A heard the outside party's 2 kHz at 141/143 dB and the caller's 1 kHz at 0 dB; channel 2 the hold music and 0/35, 0/37 "
    + "windows of 2 kHz through each consult; Back to caller ended the leg and A heard the caller (143 dB); Hand over made a completed "
    + "external-anchored transfer of the consult's leg, its 2 kHz on channel 2 in 19/40 windows; the caller's hang-up ended it (TX-1) with no "
    + "rescue though the outside leave (moderator_ended_conference) was applied first. Busy (failed refused, held until "
    + "Resume); no answer (failed no-answer 20 s after it rang, held until Resume)" },
  // Stage 5d: `Status=paused` + `PauseBehavior=silence` (`./executor.ts`). The first real Twilio pause put the gap
  // in the file as silence (found by the import) but its recordings list never read `paused`: the update's own response
  // is the proof here (`proof: "response"`). The passing record-pause run's call ids go in `evidenceRef`.
  recordingPause: { evidenceRef: "harness record-pause run, 14 Oct 2026 (Twilio): "
    + "verified by the update's response, the gap found in "
    + "the file as silence (8.9-25.8 s), resumed by her; record-pause-transfer passed the same day", proof: "response" },
  // Stage 5e (ruling 18 reversed): listen is the muted TwiML join, whisper and barge participant updates
  // (`Coaching` / `CallSidToCoach`). Each mode flips on its own hear-matrix on Twilio. Whisper's matrix passed in
  // `supervise`; its transfer stretch can't drop to listen on Twilio (`supervise-transfer`): the
  // coached agent's browser leaves on transfer before the lead can be un-coached, and Twilio ends the coach's call with
  // it. The founder accepted that: the lead's monitoring ends (fail-safe: nobody hears her), her strip says
  // why, and she presses Listen again. Telnyx drops to listen as designed.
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
 * The worker's credentialled half. `null` when the instance has no Twilio
 * credentials — the refusing default `06` r2 EXP-1 asks for. The REST client
 * never retries on its own (autoRetry off: a retried mutation is a second
 * submission the executor did not fence) and times out at 2 s. Its host is the
 * account region's (`CAPE_TWILIO_REGION`, api.twilio.com unset; `./rest-client.ts`):
 * the conference region and the browser edge below are the media's, never the
 * REST host's.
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
    mutations: twilioMutations(client, { accountSid: creds.accountSid, baseUrl: e.BASE_URL, region: creds.conferenceRegion ?? undefined }),
    sendBudgets: TWILIO_SEND_BUDGETS,
    reads: twilioReads(client, creds.accountSid),
    downloadRecording: twilioRecordingDownload({ apiKeySid: creds.apiKeySid, apiKeySecret: creds.apiKeySecret, region: creds.region }),
    // D23 (Twilio parity): the provider's copy is deleted after our verified import unless CAPE_PROVIDER_RECORDING_DELETE=off.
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
