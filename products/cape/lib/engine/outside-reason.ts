import type { CapacityRefusal } from "./external-transfer";

/**
 * What the agent is told when an outside number is refused — a blind transfer's and a consult's alike, each its own
 * reason (they all read "That target is unavailable" on a transfer before, which sent her to pick another outside
 * number that would be refused the same way). Pure, so the console's words can be pinned against it.
 *  - `target_unavailable`: not on this client's allowlist any more;
 *  - `outside_no_caller_id`: the call has no number the customer dialled to show them (a call the agent placed);
 *  - `outside_budget`: today's outside-call spend has no room for this one's maximum (Settings → Calling's limits);
 *  - `outside_limit`: the client's outside legs at once, or `EXTERNAL_TRANSFERS_PER_CLIENT_PER_DAY` in 24 hours;
 *  - `rate_unavailable`: no price for the destination's country yet.
 */
export type OutsideRefusalReason = "target_unavailable" | "outside_no_caller_id" | "outside_budget" | "outside_limit" | "rate_unavailable";
export function outsideReason(refusal: "destination" | "caller-id" | CapacityRefusal): OutsideRefusalReason {
  return refusal === "destination" ? "target_unavailable" : refusal === "caller-id" ? "outside_no_caller_id"
    : refusal === "budget" ? "outside_budget" : refusal === "rate_unavailable" ? "rate_unavailable" : "outside_limit";
}
