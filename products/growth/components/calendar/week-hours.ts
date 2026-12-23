/**
 * 07:00 to 19:00, grown to take in the week's earliest item and the end of its latest. `minutes`: each
 * item's start, minutes into its day; `itemMinutes`: how long a card is drawn.
 */
export const WEEK_START_HOUR = 7;
export const WEEK_END_HOUR = 19;

export function weekHours(minutes: readonly number[], itemMinutes: number): { start: number; end: number } {
  if (!minutes.length) return { start: WEEK_START_HOUR, end: WEEK_END_HOUR };
  const earliest = Math.min(...minutes);
  const latest = Math.max(...minutes);
  return {
    start: Math.max(0, Math.min(WEEK_START_HOUR, Math.floor(earliest / 60))),
    end: Math.min(24, Math.max(WEEK_END_HOUR, Math.ceil((latest + itemMinutes) / 60))),
  };
}
