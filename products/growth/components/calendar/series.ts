import { seriesGaps } from "@/lib/social/series-gaps";
import { seriesPostHref, wallOf, type CalendarSeries } from "./entry";
import type { SeriesGap } from "./MonthGrid";

/** On the person's clock; `lib/social/series-gaps.ts` decides which of a series' days are gaps. */
export function gapsOn(series: readonly CalendarSeries[], days: readonly string[], today: string | null, zone: string, studio?: CalendarStudio | null): SeriesGap[] {
  if (today === null) return [];
  const postDays = (id: string) => (series.find((s) => s.id === id)?.dated ?? []).map((at) => wallOf(at, zone).day);
  return seriesGaps(series, days, today, postDays).map((g) => {
    const ready = studio?.ready.some((r) => r.seriesId === g.seriesId && r.day === g.day);
    if (studio?.on) return { day: g.day, series: g.series, seriesId: g.seriesId, line: ready ? "A draft is ready for this week" : `Week ${g.week} has no post`, action: ready ? "Review" : "Draft it", href: studio.href(g.seriesId, g.day) };
    return { day: g.day, series: g.series, seriesId: g.seriesId, line: `Week ${g.week} has no post`, href: seriesPostHref(g.day, g.series) };
  });
}

export interface CalendarStudio {
  on: boolean;
  ready: ReadonlyArray<{ seriesId: string; day: string }>;
  href: (seriesId: string, day?: string) => string;
}

/** Serialisable, made a `CalendarStudio` in the client. */
export interface CalendarStudioProps {
  on: boolean;
  ready: ReadonlyArray<{ seriesId: string; day: string }>;
  base: string;
}

export const calendarStudio = (p: CalendarStudioProps | null | undefined): CalendarStudio | null =>
  p ? { on: p.on, ready: p.ready, href: (seriesId, day) => `${p.base}${p.base.includes("?") ? "&" : "?"}gaps=${encodeURIComponent(seriesId)}${day ? `&gap=${day}` : ""}` } : null;
