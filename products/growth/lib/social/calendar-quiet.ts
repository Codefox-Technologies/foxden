/**
 * Applied only while no filter narrows what the calendar shows, so the count is every kind's. It stores nothing and
 * moves nothing.
 */

export const QUIET_AT_MOST = 1;

/** At most one note. */
export function quietWeeks(days: readonly string[], countOn: (day: string) => number, today: string, taken: (day: string) => boolean = () => false): Map<string, number> {
  const notes = new Map<string, number>();
  for (let w = 0; w + 7 <= days.length; w += 7) {
    const week = days.slice(w, w + 7);
    if (week[6]! < today) continue;
    const n = week.reduce((sum, d) => sum + countOn(d), 0);
    if (n > QUIET_AT_MOST) continue;
    const free = week.slice(0, 5).find((d) => d >= today && countOn(d) === 0 && !taken(d));
    if (free) {
      notes.set(free, n);
      break;
    }
  }
  return notes;
}

export const quietLine = (n: number, kind: string | null) => (n === 0 ? "Nothing planned yet" : `One ${kind === "campaign" ? "email" : "post"} so far`);
