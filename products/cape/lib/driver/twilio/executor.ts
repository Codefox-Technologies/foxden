import type twilio from "twilio";
import { RECORDING_PAUSE_READ_GAP_MS, RECORDING_PAUSE_READS, type ProviderMutations, type SendBudgets } from "@/lib/driver/types";
import { externalParticipantParams, outboundCustomerParams } from "./conference";
import { isGeoRefusal } from "./geo";
import type { OutageProvider } from "./outage";

type Client = ReturnType<typeof twilio>;

/** The REST client's one timeout (`./index.ts`); it never retries. */
export const TWILIO_REQUEST_TIMEOUT_MS = 2000;
/** Review E7 C4: every mutation is one request, and a hold's evidence is Twilio's event, never a read. Twilio parity
 * a pause is read back from the call's recordings list (`RECORDING_PAUSE_READS`, half a second apart) and a
 * supervision mode from the participant, as on Telnyx — so those two budgets carry their reads. */
export const TWILIO_SEND_BUDGETS: SendBudgets = { terminate: TWILIO_REQUEST_TIMEOUT_MS, hold: TWILIO_REQUEST_TIMEOUT_MS,
  originateIntoSession: TWILIO_REQUEST_TIMEOUT_MS, startRecording: TWILIO_REQUEST_TIMEOUT_MS, redirect: TWILIO_REQUEST_TIMEOUT_MS,
  setRecordingPaused: TWILIO_REQUEST_TIMEOUT_MS * (1 + RECORDING_PAUSE_READS) + (RECORDING_PAUSE_READS - 1) * RECORDING_PAUSE_READ_GAP_MS,
  setMember: 2 * TWILIO_REQUEST_TIMEOUT_MS };

/** The executor's REST mutations (`ProviderMutations`). Each refuses a
 * scope other than the configured account before anything is sent. */
export function twilioMutations(client: Client, config: { accountSid: string; baseUrl: string; region?: string }): ProviderMutations {
  const { accountSid } = config;
  return {
    async terminate({ accountSid: account, callSid }) {
      if (account !== accountSid) throw new Error("cleanup_account_mismatch");
      await client.calls(callSid).update({ status: "completed" });
    },
    async hold({ accountSid: account, conferenceSid, callSid, hold, mute }) {
      if (account !== accountSid) throw new Error("hold_account_mismatch");
      // Stage 5c: `muted` only where the driver's isolation says a consult's hold must also mute (same update, as on Telnyx).
      await client.conferences(conferenceSid).participants(callSid).update({ hold, ...(typeof mute === "boolean" ? { muted: mute } : {}) });
    },
    // 0018: an anchored external transfer's leg, added to the caller's conference. Plan 03 P1 (Twilio parity): an outbound
    // call's customer, dialled into the agent's room — the fence lets one through only where outbound is proven (or the seam).
    async originateIntoSession({ accountSid: account, conferenceSid, to, from, label, ringTimeoutSeconds, maxSeconds, purpose }) {
      if (account !== accountSid) throw new Error("originate_account_mismatch");
      const args = { baseUrl: config.baseUrl, region: config.region, to, from, label, ringTimeoutSeconds, maxSeconds };
      try {
        const p = await client.conferences(conferenceSid).participants.create(purpose === "outbound-customer" ? outboundCustomerParams(args)
          : externalParticipantParams(args));
        return { callSid: p.callSid };
      } catch (error) {
        if (isGeoRefusal(error)) Object.assign(error as object, { refusal: "provider_country_blocked" });
        throw error;
      }
    },
    async startRecording({ accountSid: account, callSid, channels }) {
      if (account !== accountSid) throw new Error("recording_account_mismatch");
      const rec = await client.calls(callSid).recordings.create({ recordingChannels: channels === 2 ? "dual" : "mono", recordingTrack: "both",
        recordingStatusCallback: `${config.baseUrl.replace(/\/$/, "")}/api/voice/recording-status`, recordingStatusCallbackMethod: "POST",
        recordingStatusCallbackEvent: ["in-progress", "completed", "absent"] });
      return { recordingSid: rec.sid };
    },
    async redirect({ accountSid: account, callSid, twiml }) {
      if (account !== accountSid) throw new Error("redirect_account_mismatch");
      await client.calls(callSid).update({ twiml });
    },
    /**
     * Stage 5d (Twilio parity): the call recording's update — `Status=paused` with `PauseBehavior=silence` (RC-12: the
     * gap stays in the file as silence, time-aligned, so the import FINDS it rather than estimating a splice), and
     * `Status=in-progress` to resume. Convergent. Twilio's list never shows `paused` (first real call: RC-12 v2
     * was right), so the response's own `status` is the proof (`recordingPause.proof: "response"`): a response that
     * does not say what was asked leaves the command uncertain, and the pause unverified (fail closed).
     */
    async setRecordingPaused({ accountSid: account, callSid, recordingSid, paused }) {
      if (account !== accountSid) throw new Error("recording_account_mismatch");
      if (!/^RE[0-9a-fA-F]{32}$/.test(recordingSid)) throw new Error("invalid_recording_sid");
      const r = await client.calls(callSid).recordings(recordingSid).update(paused ? { status: "paused", pauseBehavior: "silence" } : { status: "in-progress" });
      return typeof r.status === "string" ? { status: r.status } : undefined;
    },
    /**
     * Stage 5e (Twilio parity; ruling 18 reversed by the founder): a supervisor's mode is the participant
     * update's `Muted`, `Coaching` and `CallSidToCoach` [W1] — listen `Muted=true`, whisper `Muted=false`, `Coaching=true`
     * and the coached agent's CallSid ("the participant being coached is the only participant who can hear the participant
     * who is coaching"), barge `Muted=false`, `Coaching=false`. Read back from the participant by the executor.
     */
    async setMember({ accountSid: account, conferenceSid, callSid, muted, coaching, coachCallSid }) {
      if (account !== accountSid) throw new Error("member_account_mismatch");
      if (coaching && !coachCallSid) throw new Error("coaching_needs_a_call");
      await client.conferences(conferenceSid).participants(callSid).update({ muted, coaching, ...(coaching ? { callSidToCoach: coachCallSid! } : {}) });
    },
  };
}

/** The two list calls outage recovery makes (`twilioOutageListing` filters them). */
export function twilioOutageProvider(client: Client, accountSid: string): OutageProvider {
  return { accountSid,
    listCalls: async ({ to, startedAfter, limit }) => (await client.calls.list({ to, startTimeAfter: startedAfter, limit }))
      .map(c => ({ sid: c.sid, to: c.to, from: c.from ?? null, startTime: c.startTime ?? null, endTime: c.endTime ?? null, status: String(c.status) })),
    listRecordings: async callSid => (await client.recordings.list({ callSid, limit: 20 }))
      .map(r => ({ sid: r.sid, callSid: r.callSid, source: String(r.source), channels: Number(r.channels), status: String(r.status),
        durationSeconds: r.duration == null ? null : Number(r.duration), startTime: r.startTime ?? null })) };
}
