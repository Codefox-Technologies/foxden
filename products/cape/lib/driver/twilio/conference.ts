/**
 * The only source of a conference's configuration, for every join path. Twilio takes `statusCallback`, `statusCallbackEvent` and the region from the first
 * participant to set them, so a join path that omits them makes the conference's events depend on a race. Recording configuration is deliberately absent:
 * its inheritance is documented nowhere, and nothing may rely on it.
 */

import { DEFAULT_MAX_LEG_SECONDS, memberPolicy, type ConferenceMember, type MemberPolicy } from "../conference";
export { memberPolicy, type MemberPolicy } from "../conference";

/** The contiguity check is over this declared set: a gap outside it is not loss. */
const CONFERENCE_EVENTS = ["start", "end", "join", "leave", "mute", "hold", "speaker"] as const;

/**
 * Twilio's mixer buffers each participant's incoming audio before it mixes it. Unset means `large` (~300-1000 ms of latency), `small` is ~150-200 ms. Off on
 * both legs: the round trip to Twilio is already long. The cost is that a packet arriving late is dropped; phone legs have next to no jitter, and Opus's
 * loss concealment covers the browser's.
 */
export type JitterBufferSize = "off" | "small" | "medium" | "large";
export const PHONE_JITTER_BUFFER: JitterBufferSize = "off";
export const BROWSER_JITTER_BUFFER: JitterBufferSize = "off";

export interface SharedConferenceConfig {
  /** Absolute URL; built from the configured base, never from a request header. */
  statusCallback: string;
  statusCallbackEvent: string;
  statusCallbackMethod: "POST";
  /** Optional: unset means Twilio's own default rather than one we quietly chose. */
  region?: string;
}

export function sharedConferenceConfig(baseUrl: string, region?: string | null): SharedConferenceConfig {
  const cfg: SharedConferenceConfig = {
    statusCallback: `${baseUrl.replace(/\/$/, "")}/api/voice/conference-status`,
    statusCallbackEvent: CONFERENCE_EVENTS.join(" "),
    statusCallbackMethod: "POST",
  };
  if (region) cfg.region = region;
  return cfg;
}


/**
 * The TwiML spelling. The Participants API spells the same concepts differently; the parity test asserts the two are
 * equal.
 */
export function conferenceVerbAttributes(args: {
  shared: SharedConferenceConfig;
  policy: MemberPolicy;
  participantLabel: string;
  jitterBufferSize: JitterBufferSize;
  waitUrl?: string;
}): Record<string, string> {
  const attrs: Record<string, string> = {
    statusCallback: args.shared.statusCallback,
    statusCallbackEvent: args.shared.statusCallbackEvent,
    statusCallbackMethod: args.shared.statusCallbackMethod,
    endConferenceOnExit: String(args.policy.endConferenceOnExit),
    startConferenceOnEnter: String(args.policy.startConferenceOnEnter),
    muted: String(args.policy.muted),
    participantLabel: args.participantLabel,
    beep: "false",
    jitterBufferSize: args.jitterBufferSize,
  };
  if (args.waitUrl) { attrs.waitUrl = args.waitUrl; attrs.waitMethod = "GET"; }
  if (args.shared.region) attrs.region = args.shared.region;
  return attrs;
}

/** The leg terms are Twilio's own and not in the plan: the renderer knows whether the leg is a phone or a browser. */
export function memberVerbAttributes(m: ConferenceMember, leg: { jitterBufferSize: JitterBufferSize; waitUrl?: string }): Record<string, string> {
  return conferenceVerbAttributes({ shared: sharedConferenceConfig(m.callbackBase, m.region),
    policy: { endConferenceOnExit: m.endOnExit, startConferenceOnEnter: m.startOnEnter, muted: m.muted }, participantLabel: m.label, ...leg });
}

/**
 * The conference's first-participant-wins terms are `ConferenceStatusCallback*` here and plain `statusCallback*` on the TwiML verb. A participant's own
 * `StatusCallback` is the call's callback, a different subscription.
 */
function participantCreateParams(args: {
  shared: SharedConferenceConfig;
  policy: MemberPolicy;
  participantLabel: string;
  jitterBufferSize: JitterBufferSize;
  maxSeconds?: number;
}): Record<string, string> {
  const params: Record<string, string> = {
    ConferenceStatusCallback: args.shared.statusCallback,
    ConferenceStatusCallbackEvent: args.shared.statusCallbackEvent,
    ConferenceStatusCallbackMethod: args.shared.statusCallbackMethod,
    EndConferenceOnExit: String(args.policy.endConferenceOnExit),
    StartConferenceOnEnter: String(args.policy.startConferenceOnEnter),
    Muted: String(args.policy.muted),
    Label: args.participantLabel,
    Beep: "false",
    JitterBufferSize: args.jitterBufferSize,
    TimeLimit: String(args.maxSeconds ?? DEFAULT_MAX_LEG_SECONDS),
  };
  if (args.shared.region) params.Region = args.shared.region;
  return params;
}

/**
 * An external transfer's leg: it joins unmuted, neither starts nor ends the conference, and carries our `leg_` id as its label. `Timeout` bounds the ring;
 * `TimeLimit` is the destination's cap.
 */
export function externalParticipantParams(args: { baseUrl: string; region?: string | null; to: string; from: string; label: string;
  ringTimeoutSeconds: number; maxSeconds: number; byocTrunkSid?: string }) {
  const p = participantCreateParams({ shared: sharedConferenceConfig(args.baseUrl, args.region), policy: memberPolicy("external", { preAdmitted: true }),
    participantLabel: args.label, jitterBufferSize: PHONE_JITTER_BUFFER, maxSeconds: args.maxSeconds });
  return {
    from: args.from, to: args.to, label: p.Label, beep: p.Beep, muted: p.Muted === "true", jitterBufferSize: p.JitterBufferSize,
    startConferenceOnEnter: p.StartConferenceOnEnter === "true", endConferenceOnExit: p.EndConferenceOnExit === "true",
    conferenceStatusCallback: p.ConferenceStatusCallback, conferenceStatusCallbackEvent: p.ConferenceStatusCallbackEvent.split(" "),
    conferenceStatusCallbackMethod: p.ConferenceStatusCallbackMethod, timeLimit: Number(p.TimeLimit), timeout: args.ringTimeoutSeconds,
    statusCallback: `${args.baseUrl.replace(/\/$/, "")}/api/voice/call-status`, statusCallbackMethod: "POST", statusCallbackEvent: ["ringing", "completed"],
    ...(p.Region ? { region: p.Region } : {}),
    ...(args.byocTrunkSid ? { byoc: args.byocTrunkSid } : {}),
  };
}

/**
 * An outbound call's customer, dialled into the agent's room: it starts a room on entering and ends it on exit. No early media: Twilio's default is true,
 * which would put the ringing leg in the room and let the join read as an answer. The agent hears the room's wait audio until then.
 */
export function outboundCustomerParams(args: { baseUrl: string; region?: string | null; to: string; from: string; label: string;
  ringTimeoutSeconds: number; maxSeconds: number; byocTrunkSid?: string }) {
  const p = participantCreateParams({ shared: sharedConferenceConfig(args.baseUrl, args.region),
    policy: memberPolicy("customer", { preAdmitted: true, purpose: "outbound-prejoin" }), participantLabel: args.label, jitterBufferSize: PHONE_JITTER_BUFFER,
    maxSeconds: args.maxSeconds });
  return {
    from: args.from, to: args.to, label: p.Label, beep: p.Beep, muted: p.Muted === "true", earlyMedia: false, jitterBufferSize: p.JitterBufferSize,
    startConferenceOnEnter: p.StartConferenceOnEnter === "true", endConferenceOnExit: p.EndConferenceOnExit === "true",
    conferenceStatusCallback: p.ConferenceStatusCallback, conferenceStatusCallbackEvent: p.ConferenceStatusCallbackEvent.split(" "),
    conferenceStatusCallbackMethod: p.ConferenceStatusCallbackMethod, timeLimit: Number(p.TimeLimit), timeout: args.ringTimeoutSeconds,
    statusCallback: `${args.baseUrl.replace(/\/$/, "")}/api/voice/call-status`, statusCallbackMethod: "POST", statusCallbackEvent: ["ringing", "answered", "completed"],
    ...(p.Region ? { region: p.Region } : {}),
    ...(args.byocTrunkSid ? { byoc: args.byocTrunkSid } : {}),
  };
}
