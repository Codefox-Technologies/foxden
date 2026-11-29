/**
 * How long this one call may run before the hard cap ends it, in seconds.
 *
 * The app may ask for less than the instance's own cap (`config.maxMeetingSec`)
 * on a dispatch: the Foxden playground sends `maxMeetingSec` so a free bot
 * leaves after its limit (the app's lib/playground.ts). It can never ask for
 * more, and anything that is not a positive whole number of seconds (absent,
 * as every other install sends it) leaves the instance's cap as it is.
 */
export function meetingCapSec(requested: unknown, ceiling: number): number {
  if (typeof requested !== "number" || !Number.isInteger(requested) || requested <= 0) return ceiling;
  return Math.min(requested, ceiling);
}
