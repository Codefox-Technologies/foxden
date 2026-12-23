/**
 * The app may ask for less than the instance's own cap, never more. Anything that is not a positive whole
 * number leaves the cap as it is.
 */
export function meetingCapSec(requested: unknown, ceiling: number): number {
  if (typeof requested !== "number" || !Number.isInteger(requested) || requested <= 0) return ceiling;
  return Math.min(requested, ceiling);
}
