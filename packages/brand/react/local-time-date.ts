/**
 * No client directive: a server component may not call a function exported from a "use client" module, and
 * `Timeline` renders on the server.
 */

/** Unzoned ISO date-times are treated as UTC, never as the server's local time. */
export function localTimeDate(at: Date | string | number): Date | null {
  const input = typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(at) ? `${at}Z` : at;
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}
