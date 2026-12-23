export type MemberRole = "customer" | "agent" | "external" | "supervisor";

export interface MemberPolicy {
  /**
   * The customer's participant ends the conference on exit; no other leg does. That makes a customer hang-up release every other leg in one
   * provider-side step, and stops an agent refresh ending the call.
   */
  endConferenceOnExit: boolean;
  startConferenceOnEnter: boolean;
  /**
   * A member that cannot be fully admitted before it joins is created muted until its admission is `admitted`. Mute is NOT isolation: a muted
   * Twilio participant still hears the conference.
   */
  muted: boolean;
}

export type SessionPurpose = "main-customer" | "consult-internal" | "supervisor-only" | "outbound-prejoin";

/**
 * The purposes whose startup rule is "the customer starts it". `consult-internal` and `supervisor-only` are deliberately not here: both members
 * would wait for someone else to start the conference, a silent stuck call. They are refused until they have their own configuration.
 */
const CUSTOMER_STARTS: ReadonlySet<SessionPurpose> = new Set(["main-customer", "outbound-prejoin"]);

export function memberPolicy(
  role: MemberRole,
  opts: { preAdmitted: boolean; purpose?: SessionPurpose },
): MemberPolicy {
  const purpose = opts.purpose ?? "main-customer";
  if (!CUSTOMER_STARTS.has(purpose)) {
    throw new Error(
      `conference: ${purpose} sessions need their own startup policy (CL-2); this helper only covers ${[...CUSTOMER_STARTS].join(" and ")}`,
    );
  }
  // A supervisor always joins MUTED: whisper and barge are participant updates after its join is confirmed, never the
  // document. It neither starts nor ends the room.
  if (role === "supervisor") return { endConferenceOnExit: false, startConferenceOnEnter: false, muted: true };
  return {
    endConferenceOnExit: role === "customer",
    // The customer's arrival starts the conference. An outbound call's room is the agent's first: she starts it, and
    // the customer still ends it on exit. Her leg never ends it: a drop after the answer is a lost agent, held and
    // rescued like any other.
    startConferenceOnEnter: role === "customer" || (purpose === "outbound-prejoin" && role === "agent"),
    muted: !opts.preAdmitted,
  };
}

/**
 * Every leg we create carries a provider-side maximum duration: the backstop that survives the loss of all our processes, and what makes the
 * `spend` reservation's maximum computable.
 */
export const DEFAULT_MAX_LEG_SECONDS = 4 * 60 * 60;

export interface ConferenceMember {
  label: string;
  startOnEnter: boolean;
  endOnExit: boolean;
  muted: boolean;
  callbackBase: string;
  region?: string;
}

export function conferenceMember(args: { role: MemberRole; preAdmitted: boolean; purpose?: SessionPurpose; label: string;
  baseUrl: string; region?: string | null }): ConferenceMember {
  const policy = memberPolicy(args.role, { preAdmitted: args.preAdmitted, purpose: args.purpose });
  return { label: args.label, startOnEnter: policy.startConferenceOnEnter, endOnExit: policy.endConferenceOnExit, muted: policy.muted,
    callbackBase: args.baseUrl.replace(/\/$/, ""), ...(args.region ? { region: args.region } : {}) };
}
