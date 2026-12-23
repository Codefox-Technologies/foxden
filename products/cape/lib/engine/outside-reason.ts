import type { CapacityRefusal } from "./external-transfer";

/**
 * Why an outside number is refused, for a blind transfer and a consult alike. Pure, so the console's words can be
 * pinned against it. `outside_no_caller_id`: a call the agent placed has no number the customer dialled to show.
 * `outside_budget`: today's spend has no room for this one's maximum. `outside_limit`: the client's outside legs at
 * once, or its transfers in 24 hours. `rate_unavailable`: no price for the destination's country yet.
 */
export type OutsideRefusalReason = "target_unavailable" | "outside_no_caller_id" | "outside_budget" | "outside_limit" | "rate_unavailable";
export function outsideReason(refusal: "destination" | "caller-id" | CapacityRefusal): OutsideRefusalReason {
  return refusal === "destination" ? "target_unavailable" : refusal === "caller-id" ? "outside_no_caller_id"
    : refusal === "budget" ? "outside_budget" : refusal === "rate_unavailable" ? "rate_unavailable" : "outside_limit";
}
