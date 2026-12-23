import { createHash } from "node:crypto";

/**
 * No random number at run time: the lane is a hash of the journey, the step and the contact, so a re-run, a replay
 * and an audit all give the same answer. The round is left out of the seed on purpose: a person who comes back takes
 * the same path again. A new version that changes the shares moves only people whose bucket lies between the old
 * share and the new one.
 */

export function laneFor(seed: { journeyId: string; stepId: string; contactId: string }, shareA: number): "a" | "b" {
  return bucketOf(seed) < shareA * 100 ? "a" : "b";
}

/** 0 to 9,999: path a takes the buckets under its share times a hundred. */
export function bucketOf(seed: { journeyId: string; stepId: string; contactId: string }): number {
  const h = createHash("sha256").update(`${seed.journeyId}:${seed.stepId}:${seed.contactId}`).digest();
  return h.readUInt32BE(0) % 10_000;
}
