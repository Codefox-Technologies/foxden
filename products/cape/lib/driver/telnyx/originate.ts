import { memberPolicy } from "@/lib/driver/conference";
import type { OriginateParticipant } from "@/lib/driver/types";
import { voiceUrl } from "@/lib/driver/paths";
import type { TelnyxApi } from "./api";
import { telnyxIds } from "./fields";

/**
 * Slice 6 (DR G9 / TX-E5): an anchored external transfer's leg on TeXML —
 * `POST /v2/texml/Accounts/{account}/Conferences/{ConferenceSid}/Participants`
 * (OpenAPI `DialTexmlConferenceParticipant`, fetched). Form fields,
 * as documented there:
 *
 *  - `To` / `From`: the allowlisted destination and the number the customer
 *    dialled (the engine's caller ID, a number the client holds on Telnyx). The
 *    call is placed under the TeXML app's outbound voice profile, which must
 *    allow the destination's country (`scripts/telnyx-setup.ts`); without one,
 *    Telnyx refuses the create (a 4xx: the executor's never-executed proof);
 *  - `Label`: our `leg_` id. TeXML participants are addressable by label
 *    (`…/Participants/{call_sid_or_participant_label}`), which is how the
 *    reconciler finds a participant whose create response was lost;
 *  - `Timeout`: the ring, "between 5 and 120" (TX-4's setup + alerting, 30 s);
 *  - `TimeLimit`: "the maximum duration of the call in seconds" — the
 *    destination's cap (CL-4's provider-side backstop). Whether it counts from
 *    the answer or from the dial is not documented (unconfirmed; the engine's
 *    own clock counts from the answer and ends the leg first either way);
 *  - the member's flags from the one neutral policy (`external`, pre-admitted):
 *    unmuted, neither starts nor ends the room (CL-1); `EarlyMedia=false` (the
 *    documented default, said explicitly: the party is bridged on answer, so
 *    the held caller never hears the far end ringing or its announcements);
 *  - `StatusCallback*`: the leg's own call status on our Telnyx route, `ringing`
 *    (TX-4's alerting point) and `completed` (whose `CallStatus` is completed |
 *    busy | no-answer | canceled | failed — the failure causes);
 *  - `ConferenceStatusCallback*`: the room's callback terms again (CL-3: every
 *    join path passes them). This endpoint documents only `start end join
 *    leave` (no `speaker`), so that is what is sent; the room's own terms were
 *    set by the customer's `<Conference>`. Whether Telnyx keeps the first
 *    participant's terms (as Twilio documents) is TX-E6, unconfirmed.
 *
 * No `ApplicationSid`: it is "required unless joining an existing conference by
 * its ConferenceSid", which this always is, and naming the app could make
 * Telnyx fetch its voice URL for the new leg. No `Region` (TeXML has none).
 */
export const ORIGINATE_TIMEOUT_MS = 5000;

export function externalParticipantForm(args: { baseUrl: string; to: string; from: string; label: string; ringTimeoutSeconds: number;
  maxSeconds: number }): Record<string, string> {
  return participantForm(args, memberPolicy("external", { preAdmitted: true }), "ringing completed");
}

/**
 * Plan 03 P1: an outbound call's customer, dialled into the room the agent already started — the same request with
 * CL-2's member (it starts a room on entering and ENDS it on exit, CL-1) and its answer reported: `answered` is the
 * proof of an answer (§3.5), since a conference join is not. `EarlyMedia=false` as the external leg proved it; the
 * agent hears a ringback her own console plays while this leg rings.
 *
 * `ApplicationSid` (the TeXML app): the first real call (stage 3a) was refused 422 `10015` "The requested
 * connection_id … is either invalid or does not exist" without it — the agent's room was started by her browser leg
 * on the credential connection, which has no webhook URL (and no outbound profile), so the new leg needs a connection
 * named. The external leg's room is the caller's, started on the TeXML app, so it never needed one.
 */
export function outboundCustomerForm(args: { baseUrl: string; to: string; from: string; label: string; ringTimeoutSeconds: number;
  maxSeconds: number; applicationSid: string | null }): Record<string, string> {
  const { applicationSid, ...rest } = args;
  return { ...participantForm(rest, memberPolicy("customer", { preAdmitted: true, purpose: "outbound-prejoin" }), "ringing answered completed"),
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
 * The executor's `originateIntoSession` on TeXML. The 200's `call_sid` is the
 * new leg's id (EX-17); one that is not a Telnyx call id is returned as is and
 * the dispatcher's id check leaves the command `uncertain`, never bound. Its
 * own 5 s timeout, as the hold update's: a create whose answer outlives the
 * client's 2 s default would be `uncertain` though Telnyx placed the call; 5 s
 * keeps the request inside the 10 s executor lease.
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
