/**
 * Reading an instant, with no client directive: `Timeline` renders on the server and reads every event's time
 * through this, and a server component may not call a function exported from a "use client" module (Next throws
 * "Attempted to call localTimeDate() from the server", found by Pampas' activity and response screens). `LocalTime`
 * re-exports it, so existing imports keep working.
 */

/** Unzoned ISO date-times are treated as UTC, never as the server's local time. */
export function localTimeDate(at: Date | string | number): Date | null {
  const input = typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(at) ? `${at}Z` : at;
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}
