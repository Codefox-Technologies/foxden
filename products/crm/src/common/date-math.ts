/**
 * Calendar-day arithmetic on YYYY-MM-DD strings, done in UTC so no zone or DST
 * step can shift a date. The one `addDays` / `addMonths` for the whole app.
 */

/** A day held as YYYY-MM-DD, `n` days on. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The first of the month (YYYY-MM-DD), `n` months on from the month `day` is in. */
export function addMonths(day: string, n: number): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}
