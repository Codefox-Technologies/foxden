/**
 * Conference configuration, in one place, for every join path (`05` v3 CL-1,
 * CL-3, CL-4; `06` r2 ADM-5, VOC-1).
 *
 * CL-3 is the reason this module exists rather than each route building its
 * own parameters. Verified on the `<Conference>` TwiML page [T3]: *"The
 * `statusCallback` URL is set by the first Participant to join the
 * conference, subsequent setting of the `statusCallback` will be ignored"*;
 * the same for `statusCallbackEvent`; and *"Twilio sets the region parameter
 * from the first participant that specifies the parameter and will ignore the
 * parameter from subsequent participants."*
 *
 * So whichever leg happens to arrive first decides the conference's callback
 * configuration for everyone. If one join path omits it, the conference's
 * events depend on a race. A join path that omits them is **a defect, not a
 * variant** — which is why `sharedConferenceConfig` is the only source and
 * the parity test currently covers the TwiML and REST parameter builders.
 * Each production join path still needs its own integration assertion.
 *
 * **Recording configuration is deliberately absent.** The `record` attribute's
 * documentation carries no first-participant language, and neither does the
 * Participant resource page [T2][T3] — so recording-configuration inheritance
 * is *not documented in either place it would belong*. The recording plan
 * (`05` §5) must not rely on it, and this module must not imply it does.
 */

import { DEFAULT_MAX_LEG_SECONDS, memberPolicy, type ConferenceMember, type MemberPolicy } from "../conference";
export { DEFAULT_MAX_LEG_SECONDS, memberPolicy, type MemberPolicy, type MemberRole, type SessionPurpose } from "../conference";

/**
 * The conference events we subscribe to. `05` OB-16's contiguity check is over
 * *our declared set*, so this list is the declaration — a gap outside it is
 * not loss.
 */
export const CONFERENCE_EVENTS = ["start", "end", "join", "leave", "mute", "hold", "speaker"] as const;

/**
 * Twilio's mixer buffers each participant's incoming audio before it mixes it (`jitterBufferSize`, on `<Conference>`
 * and the Participants API alike). Unset means `large`: a 60 ms buffer that Twilio puts at ~300-1000 ms of average
 * latency, against ~150-200 ms for `small` and ~200-360 ms for `medium`, on a stream with ~20 ms of jitter
 * (twilio.com/docs/voice/twiml/conference, read). It is set per participant, so each leg gets the buffer its
 * own network needs. A phone leg reaches Twilio over a carrier interconnect with next to no jitter (Voice Insights on
 * Bastian's call: 0.07 ms average, 1.9 ms worst), so `small`. A browser leg crosses the public internet (the
 * same call: ~10 ms average, 33 ms worst, Cape Town to Dublin), so `medium`, where `small` would turn its bursts into
 * choppy audio.
 *
 * The phone leg's buffer is `off`. Bastian: "massive delays on the calls. Could be like a second or so".
 * His media goes Cape Town → Dublin → Cape Town both ways (Twilio has no African region or edge: 183-186 ms round trip
 * to the browser, and the phone leg tagged `high_latency` at 183 ms), and the mixer's buffers sit on top of that.
 * `off` "completely disables the buffer ... Twilio will add no extra latency when mixing"; the cost is that a packet
 * arriving late is dropped. The phone legs of his calls measured 0.02-0.3 ms average jitter, 1.3 ms worst
 * but for one 27 ms spike: nothing to smooth, so the ~150-200 ms `small` added to every word the callee says bought
 * nothing. The browser leg keeps `medium`: its jitter is real.
 *
 * The browser leg goes to `small`. Bastian, after the phone leg's change: "still a massive delay... I don't
 * think we can really get around this round trip". The distance is fixed (no Twilio region or edge nearer Cape Town),
 * so what is left to take off is ours. Voice Insights on his browser legs that morning (14 calls): 0.5-10.8 ms average
 * jitter, 24-25 ms worst on most, 32 and 50 ms once each — within what `small` absorbs, where `medium` was sized for the
 * 33 ms worst of a single call and adds ~50-160 ms to every word he hears. The trade is a rare clipped syllable
 * on a spike, against a shorter pause on every turn of every call.
 *
 * The browser leg's buffer is `off` too. Bastian: the delay still has to go or cold outreach will not work,
 * and CloudTalk, over the same Europe round trip, feels immediate. His call that morning measured 0 packets lost and
 * 26 ms worst jitter on the browser leg (Cape's audio report), and `small` is Twilio's ~150-200 ms on every word he
 * says. Off adds nothing; a packet that arrives late is dropped instead, which Opus's loss concealment covers for one.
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

/**
 * The first-participant-wins terms. Every join path passes these, identically.
 */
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
 * `<Conference>` attributes for the instruction handler's TwiML.
 *
 * Attribute names are the TwiML spelling (lowerCamel); the Participants API
 * spells the same concepts differently, which is exactly the drift `06` VOC-1
 * is about — so both are produced here and asserted equal by the parity test.
 */
export function conferenceVerbAttributes(args: {
  shared: SharedConferenceConfig;
  policy: MemberPolicy;
  participantLabel: string;
  jitterBufferSize: JitterBufferSize;
  /** What this member hears while the room has not started (`./ringback.ts`); unset is Twilio's standard hold music. */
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

/** A committed plan's neutral member, in the TwiML spelling: the one place a
 * plan's `ConferenceMember` becomes `<Conference>` attributes (driver slice 0).
 * The leg terms are Twilio's own and not in the plan: the renderer knows which
 * document it is drawing, and so whether the leg is a phone or a browser. */
export function memberVerbAttributes(m: ConferenceMember, leg: { jitterBufferSize: JitterBufferSize; waitUrl?: string }): Record<string, string> {
  return conferenceVerbAttributes({ shared: sharedConferenceConfig(m.callbackBase, m.region),
    policy: { endConferenceOnExit: m.endOnExit, startConferenceOnEnter: m.startOnEnter, muted: m.muted }, participantLabel: m.label, ...leg });
}

/**
 * Participants API create parameters.
 *
 * The mapping that matters: the conference's first-participant-wins terms are
 * `ConferenceStatusCallback*` here and plain `statusCallback*` on the TwiML
 * verb. A participant's own `StatusCallback` is the **call**'s callback and is
 * a different subscription — conflating the two is how a join path ends up
 * setting neither conference events nor the ones it meant to.
 */
export function participantCreateParams(args: {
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
 * The first-participant-wins terms a join path emits, normalised across the
 * two spellings. The parity test compares this, not the raw parameter maps.
 */
export function firstParticipantTerms(
  emitted: Record<string, string>,
): { statusCallback?: string; statusCallbackEvent?: string; statusCallbackMethod?: string; region?: string } {
  return {
    statusCallback: emitted.statusCallback ?? emitted.ConferenceStatusCallback,
    statusCallbackEvent: emitted.statusCallbackEvent ?? emitted.ConferenceStatusCallbackEvent,
    statusCallbackMethod: emitted.statusCallbackMethod ?? emitted.ConferenceStatusCallbackMethod,
    region: emitted.region ?? emitted.Region,
  };
}

/**
 * 0018: the Participants API create options for an anchored external
 * transfer's leg, in twilio-node's spelling. The conference terms come from
 * `participantCreateParams` (so the parity test covers this path too); the
 * member is an `external` one, pre-admitted — an allowlisted destination the
 * admin chose — so it joins unmuted, neither starts nor ends the conference
 * (CL-1: only the customer's exit ends it), and carries our `leg_` id as its
 * label. Its own call status callback reports `ringing` (TX-4's alerting
 * point) and the final status; `Timeout` bounds the ring and `TimeLimit` is
 * the destination's cap (CL-4).
 */
export function externalParticipantParams(args: { baseUrl: string; region?: string | null; to: string; from: string; label: string;
  ringTimeoutSeconds: number; maxSeconds: number }) {
  const p = participantCreateParams({ shared: sharedConferenceConfig(args.baseUrl, args.region), policy: memberPolicy("external", { preAdmitted: true }),
    participantLabel: args.label, jitterBufferSize: PHONE_JITTER_BUFFER, maxSeconds: args.maxSeconds });
  return {
    from: args.from, to: args.to, label: p.Label, beep: p.Beep, muted: p.Muted === "true", jitterBufferSize: p.JitterBufferSize,
    startConferenceOnEnter: p.StartConferenceOnEnter === "true", endConferenceOnExit: p.EndConferenceOnExit === "true",
    conferenceStatusCallback: p.ConferenceStatusCallback, conferenceStatusCallbackEvent: p.ConferenceStatusCallbackEvent.split(" "),
    conferenceStatusCallbackMethod: p.ConferenceStatusCallbackMethod, timeLimit: Number(p.TimeLimit), timeout: args.ringTimeoutSeconds,
    statusCallback: `${args.baseUrl.replace(/\/$/, "")}/api/voice/call-status`, statusCallbackMethod: "POST", statusCallbackEvent: ["ringing", "completed"],
    ...(p.Region ? { region: p.Region } : {}),
  };
}

/**
 * Plan 03 P1 on Twilio (Twilio parity): an outbound call's customer, dialled into the room the agent's
 * browser leg already started — CL-2's member (it starts a room on entering and ENDS it on exit, CL-1), its answer
 * reported by its own call status (`answered`: §3.5 — a conference join is not proof of an answer), and no early
 * media: Twilio's default `earlyMedia` is true, which would put the ringing leg in the room before anyone answered and
 * let the join read as an answer. The agent hears the room's wait audio, the ringback (`./ringback.ts`), until the
 * answer starts the room. Same conference terms as every join path (CL-3).
 */
export function outboundCustomerParams(args: { baseUrl: string; region?: string | null; to: string; from: string; label: string;
  ringTimeoutSeconds: number; maxSeconds: number }) {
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
  };
}
