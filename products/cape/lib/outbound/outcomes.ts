/** The two built-in outcome sets' values. A call's own set is read from `lib/campaigns`, never from here. */
export const INBOUND_OUTCOMES = ["resolved", "follow_up", "wrong_number", "not_interested", "other"] as const;
export const OUTBOUND_OUTCOMES = ["interested", "not_interested", "call_back_later", "wrong_number", "do_not_call", "left_voicemail", "machine_no_message"] as const;
type InboundOutcome = typeof INBOUND_OUTCOMES[number];
export type OutboundOutcome = typeof OUTBOUND_OUTCOMES[number];
export type Outcome = InboundOutcome | OutboundOutcome;
export type OutcomeSet = "inbound" | "outbound";
export type OutcomeGroup = "connected" | "no-contact";

export const OUTCOME_LABELS: Record<Outcome, string> = {
  resolved: "Resolved", follow_up: "Follow up", wrong_number: "Wrong number", not_interested: "Not interested", other: "Other",
  interested: "Interested", call_back_later: "Call back later", do_not_call: "Do not call", left_voicemail: "Left voicemail",
  machine_no_message: "Machine, no message",
};
export const OUTCOME_SET_NAMES: Record<OutcomeSet, string> = { inbound: "provisional-m1", outbound: "outbound-p2" };

export function outcomeGroup(outcome: OutboundOutcome): OutcomeGroup {
  return outcome === "left_voicemail" || outcome === "machine_no_message" ? "no-contact" : "connected";
}

/** Never "answered" in a list or a report. */
export const UNANSWERED_OUTBOUND_OUTCOMES = ["busy", "no-answer", "invalid-number", "network-failure", "failed", "cancelled-by-us", "not-connected",
  "not-dialled", "agent-lost"] as const;
export function unansweredOutbound(outcome: string | null): boolean {
  return !!outcome && (UNANSWERED_OUTBOUND_OUTCOMES as readonly string[]).includes(outcome);
}
