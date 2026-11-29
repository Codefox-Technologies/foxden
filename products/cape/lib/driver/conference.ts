/**
 * The provider-neutral half of conference membership (`05` v3 CL-1, CL-4,
 * AD-4): who a member is and how it behaves in the room. How a provider spells
 * it — TwiML attributes, Participants API parameters, the callback terms every
 * join path must repeat (CL-3) — is the driver's (`lib/driver/twilio/conference.ts`).
 */

/** Admission roles, as `admissions.role` stores them. */
export type MemberRole = "customer" | "agent" | "external" | "supervisor";

export interface MemberPolicy {
  /**
   * CL-1: the customer's participant ends the conference on exit; no other leg
   * does. That single flag is what makes a customer hang-up release every
   * agent, supervisor, anchored-external and fork leg in one provider-side
   * step — and what stops an agent refresh ending the call.
   */
  endConferenceOnExit: boolean;
  startConferenceOnEnter: boolean;
  /**
   * AD-4: a member on a path that cannot be fully pre-admitted before it joins
   * is created muted, and stays muted until the admission decision is
   * `admitted`.
   *
   * Mute is NOT isolation. Verified [T3]: *"the participant will only be able
   * to listen to people on the conference"* — it stops the member speaking and
   * still lets it hear. This flag protects the conference from the member; it
   * does not protect the conversation from being heard by the member.
   */
  muted: boolean;
}

/** `06` §9.1 session purposes, as `media_sessions.kind` stores them. */
export type SessionPurpose = "main-customer" | "consult-internal" | "supervisor-only" | "outbound-prejoin";

/**
 * The purposes whose startup rule is "the customer starts it".
 *
 * `consult-internal` and `supervisor-only` are deliberately **not** here.
 * Deriving `startConferenceOnEnter` from role alone gives a consult session
 * between two agents two members that both wait for someone else to start it,
 * and the documented behaviour of a conference nobody starts is that everyone
 * sits in the waiting state — a silent stuck call rather than an error. CL-2
 * gives those sessions their own configuration; until that exists this refuses
 * them rather than producing one.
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
  // Stage 5e (plan 04 Phase 4): a supervisor joins MUTED, always — listen; whisper and barge are participant updates
  // after its join is confirmed, never the document. It neither starts nor ends the room (CL-1: only the customer ends it).
  if (role === "supervisor") return { endConferenceOnExit: false, startConferenceOnEnter: false, muted: true };
  return {
    endConferenceOnExit: role === "customer",
    // The customer's arrival starts the conference; everyone else joins one
    // that is already running or waits in it. CL-2, plan 03 P1: an outbound
    // call's room is the agent's first — she starts it, and the customer is
    // dialled into it (and still ends it on exit). Her leg never ends it: a
    // drop after the answer is a lost agent, held and rescued like any other.
    startConferenceOnEnter: role === "customer" || (purpose === "outbound-prejoin" && role === "agent"),
    muted: !opts.preAdmitted,
  };
}

/**
 * CL-4: every leg we create carries a provider-side maximum duration — the
 * backstop that survives the loss of every one of our processes, and the bound
 * that makes the `spend` reservation's maximum computable (`05` §7.3).
 */
export const DEFAULT_MAX_LEG_SECONDS = 4 * 60 * 60;

/**
 * One member's join, as a committed plan stores it: neutral data the driver
 * spells at render time (`lib/driver/twilio/render.ts`). `callbackBase` is the
 * configured public base the provider's session callbacks go to; `region` is
 * the optional media region, unset meaning the provider's own default.
 */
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
