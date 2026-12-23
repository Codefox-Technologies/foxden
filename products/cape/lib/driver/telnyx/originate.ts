import { memberPolicy } from "@/lib/driver/conference";
import type { OriginateParticipant } from "@/lib/driver/types";
import { voiceUrl } from "@/lib/driver/paths";
import type { TelnyxApi } from "./api";
import { telnyxIds } from "./fields";

/**
 * An external transfer's leg on TeXML. `Label` is our `leg_` id, how the reconciler finds a participant whose create response was lost. `Timeout` is
 * the ring (5 to 120 s), `TimeLimit` the destination's cap; whether it counts from the answer is not documented, and the engine's own clock ends the
 * leg first. `EarlyMedia=false`: the held caller never hears the far end ringing. No `ApplicationSid`: naming the app could make Telnyx fetch its
 * voice URL for the new leg. The app's outbound voice profile must allow the destination's country, or Telnyx refuses the create.
 */
export const ORIGINATE_TIMEOUT_MS = 5000;

export function externalParticipantForm(args: { baseUrl: string; to: string; from: string; label: string; ringTimeoutSeconds: number;
  maxSeconds: number }): Record<string, string> {
  return participantForm(args, memberPolicy("external", { preAdmitted: true }), "ringing completed");
}

/**
 * An outbound call's customer, dialled into the agent's room. It starts a room on entering and ends it on exit. `answered` is the proof of an answer; a
 * conference join is not. `EarlyMedia=true`: with `false`, Telnyx put the callee in the room 1.7 s after they picked up, and their hello went to
 * silence. `ApplicationSid` is needed here (else 422 `10015`): the room was started on the credential connection, which has no webhook URL.
 */
export function outboundCustomerForm(args: { baseUrl: string; to: string; from: string; label: string; ringTimeoutSeconds: number;
  maxSeconds: number; applicationSid: string | null }): Record<string, string> {
  const { applicationSid, ...rest } = args;
  return { ...participantForm(rest, memberPolicy("customer", { preAdmitted: true, purpose: "outbound-prejoin" }), "ringing answered completed"), EarlyMedia: "true",
    ...(applicationSid ? { ApplicationSid: applicationSid } : {}) };
}

function participantForm(args: { baseUrl: string; to: string; from: string; label: string; ringTimeoutSeconds: number; maxSeconds: number },
  policy: ReturnType<typeof memberPolicy>, statusEvents: string): Record<string, string> {
  if (!Number.isInteger(args.ringTimeoutSeconds) || args.ringTimeoutSeconds < 5 || args.ringTimeoutSeconds > 120) throw new Error("telnyx_ring_timeout_out_of_range");
  if (!Number.isInteger(args.maxSeconds) || args.maxSeconds < 1 || args.maxSeconds > 14400) throw new Error("telnyx_time_limit_out_of_range");
  return {
    To: args.to, From: args.from, Label: args.label, Timeout: String(args.ringTimeoutSeconds), TimeLimit: String(args.maxSeconds),
    Muted: String(policy.muted), StartConferenceOnEnter: String(policy.startConferenceOnEnter), EndConferenceOnExit: String(policy.endConferenceOnExit),
    Beep: "false", EarlyMedia: "false",
    StatusCallback: voiceUrl(args.baseUrl, "call-status", "telnyx"), StatusCallbackMethod: "POST", StatusCallbackEvent: statusEvents,
    ConferenceStatusCallback: voiceUrl(args.baseUrl, "conference-status", "telnyx"), ConferenceStatusCallbackMethod: "POST",
    ConferenceStatusCallbackEvent: "start end join leave",
  };
}

/**
 * An id that is not a Telnyx call id is returned as is: the dispatcher then leaves the command `uncertain`, never bound. Its own 5 s timeout: a slow
 * create would be `uncertain` though Telnyx placed the call, and 5 s stays inside the 10 s executor lease.
 */
export function telnyxOriginate(api: TelnyxApi, accountSid: string, baseUrl: string, texmlAppId: string | null = null): OriginateParticipant {
  return async ({ accountSid: account, conferenceSid, to, from, label, ringTimeoutSeconds, maxSeconds, purpose }) => {
    if (account !== accountSid) throw new Error("originate_account_mismatch");
    if (!telnyxIds.uuid(conferenceSid)) throw new Error("originate_conference_invalid");
    const form = purpose === "outbound-customer" ? outboundCustomerForm({ baseUrl, to, from, label, ringTimeoutSeconds, maxSeconds, applicationSid: texmlAppId })
      : externalParticipantForm({ baseUrl, to, from, label, ringTimeoutSeconds, maxSeconds });
    const p = await api.postForm<{ call_sid?: unknown }>(`/v2/texml/Accounts/${encodeURIComponent(accountSid)}/Conferences/${encodeURIComponent(conferenceSid)}/Participants`,
      form, { timeoutMs: ORIGINATE_TIMEOUT_MS });
    return { callSid: typeof p.call_sid === "string" ? p.call_sid : "" };
  };
}
