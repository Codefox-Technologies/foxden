/**
 * Wrap-up outcomes by direction (plan 03 P2). Pure and dependency-free. Since plan 03 P7 these are the two built-in outcome
 * sets' values (`lib/campaigns/builtin.ts`); the engine and the console's wrap-up (stage 8b-2) read a call's set from there.
 *
 *  - An inbound call keeps the provisional M1 set (Bastian still owes the real one).
 *  - An outbound call that connected gets the two-level outbound set, fixed in code until P7 makes it configurable:
 *    Connected → Interested · Not interested · Call back later · Wrong number · Do not call;
 *    No contact → Left voicemail · Machine, no message.
 *    "Do not call" writes a suppression entry inside the wrap-up decision. A call back's "Mark the voicemail done"
 *    starts ticked for a Connected outcome and unticked for No contact.
 *  - An outbound call that never connected gets no wrap-up at all — the console's result card says how it ended.
 */
export const INBOUND_OUTCOMES = ["resolved", "follow_up", "wrong_number", "not_interested", "other"] as const;
export const OUTBOUND_OUTCOMES = ["interested", "not_interested", "call_back_later", "wrong_number", "do_not_call", "left_voicemail", "machine_no_message"] as const;
export type InboundOutcome = typeof INBOUND_OUTCOMES[number];
export type OutboundOutcome = typeof OUTBOUND_OUTCOMES[number];
export type Outcome = InboundOutcome | OutboundOutcome;
/** Every value either set holds, for a request schema; the engine then checks it against the call's direction. */
export const ALL_OUTCOMES = [...new Set<Outcome>([...INBOUND_OUTCOMES, ...OUTBOUND_OUTCOMES])] as [Outcome, ...Outcome[]];
export type OutcomeSet = "inbound" | "outbound";
export type OutcomeGroup = "connected" | "no-contact";

export const OUTCOME_LABELS: Record<Outcome, string> = {
  resolved: "Resolved", follow_up: "Follow up", wrong_number: "Wrong number", not_interested: "Not interested", other: "Other",
  interested: "Interested", call_back_later: "Call back later", do_not_call: "Do not call", left_voicemail: "Left voicemail",
  machine_no_message: "Machine, no message",
};
/** The set's name in the log (`wrapup.recorded.outcomeSet`). */
export const OUTCOME_SET_NAMES: Record<OutcomeSet, string> = { inbound: "provisional-m1", outbound: "outbound-p2" };

export function outcomesFor(set: OutcomeSet): readonly Outcome[] {
  return set === "outbound" ? OUTBOUND_OUTCOMES : INBOUND_OUTCOMES;
}
/** An outbound outcome's level: did the agent reach a person? */
export function outcomeGroup(outcome: OutboundOutcome): OutcomeGroup {
  return outcome === "left_voicemail" || outcome === "machine_no_message" ? "no-contact" : "connected";
}

/**
 * The system outcomes (`interactions.outcome`, `lib/outbound/status.ts` and the engine's closes) of an outbound call
 * that never connected an agent to a person: no wrap-up, and never "answered" in a list or a report.
 */
export const UNANSWERED_OUTBOUND_OUTCOMES = ["busy", "no-answer", "invalid-number", "network-failure", "failed", "cancelled-by-us", "not-connected",
  "not-dialled", "agent-lost"] as const;
export function unansweredOutbound(outcome: string | null): boolean {
  return !!outcome && (UNANSWERED_OUTBOUND_OUTCOMES as readonly string[]).includes(outcome);
}
