/** On the person's own clock; a week is Monday to Sunday. Pure and client-safe. */

export interface SeriesForGaps {
  id: string;
  name: string;
  /** Monday 1 to Sunday 7, or null (no gaps). */
  weekday: number | null;
}

export interface SeriesGapDay {
  day: string;
  seriesId: string;
  series: string;
  week: number;
}

export const isoWeekday = (day: string) => ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

const addDays = (day: string, n: number) => new Date(new Date(`${day}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/** `postDays(seriesId)` is every day a post of the series is on, shown or not. */
export function seriesGaps(series: readonly SeriesForGaps[], days: readonly string[], today: string, postDays: (seriesId: string) => readonly string[]): SeriesGapDay[] {
  const out: SeriesGapDay[] = [];
  const shown = new Set(days);
  const last = days.at(-1);
  if (!last) return out;
  for (const s of series) {
    if (!s.weekday) continue;
    const posted = [...postDays(s.id)].sort();
    // Every one of its days from today on is walked, so an empty week is counted on from the empty weeks before it even
    // when they are not shown.
    let earlier = 0;
    for (let day = addDays(today, (s.weekday - isoWeekday(today) + 7) % 7); day <= last; day = addDays(day, 7)) {
      const monday = addDays(day, 1 - isoWeekday(day));
      const sunday = addDays(monday, 6);
      if (posted.some((d) => d >= monday && d <= sunday)) continue;
      earlier += 1;
      if (shown.has(day)) out.push({ day, seriesId: s.id, series: s.name, week: posted.filter((d) => d < day).length + earlier });
    }
  }
  return out;
}
