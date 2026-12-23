"use client";

import { useEffect, useState } from "react";
import { SeriesDraftPill, SeriesStrip, type SeriesSlot } from "@/components/moments/SeriesStrip";
import { SERIES_DAY_WORDS } from "@/lib/social/series";
import { entryKey, stateOf, wallOf, type CalendarEntry, type CalendarSeries } from "./entry";
import { calendarStudio, gapsOn, type CalendarStudioProps } from "./series";

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayShort = (day: string) => `${Number(day.slice(8))} ${SHORT[Number(day.slice(5, 7)) - 1]}`;

/** Worked out on the person's own clock, as the month below it is. */
export function SeriesBar({ series, entries, days, filtered, studio }: { series: readonly CalendarSeries[]; entries: readonly CalendarEntry[]; days: readonly string[]; filtered: boolean; studio?: CalendarStudioProps | null }) {
  const [clock, setClock] = useState<{ zone: string; today: string } | null>(null);
  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    setClock({ zone, today: wallOf(new Date().toISOString(), zone).day });
  }, []);
  if (!clock || filtered) return null;
  const st = calendarStudio(studio);
  const gaps = gapsOn(series, days, clock.today, clock.zone, st);
  for (const s of series) {
    if (!s.weekday) continue;
    const posts = entries.filter((e) => e.series?.id === s.id).map((e) => ({ e, day: wallOf(e.at, clock.zone).day })).filter((x) => days.includes(x.day));
    const mine = gaps.filter((g) => g.series === s.name);
    if (!posts.length && !mine.length) continue;
    const slots: Array<SeriesSlot & { day: string }> = [
      ...posts.map(({ e, day }) => ({
        key: entryKey(e),
        day,
        label: `${dayShort(day)}, week ${e.series?.week ?? ""}`.replace(/, week $/, ""),
        state: stateOf(e),
        image: e.face?.picture ? { src: e.face.picture } : undefined,
        href: e.href,
      })),
      ...mine.map((g) => ({ key: `gap:${g.day}`, day: g.day, label: `${dayShort(g.day)}, ${g.line.replace(" has no post", "").toLowerCase()}`, gap: true, href: g.href })),
    ].sort((a, b) => a.day.localeCompare(b.day));
    const next = mine[0];
    return (
      <SeriesStrip
        name={s.name}
        cadence={SERIES_DAY_WORDS[s.weekday - 1]}
        slots={slots}
        action={
          next ? (
            st?.on ? (
              <SeriesDraftPill href={st.href(s.id)}>{mine.length === 1 ? "Draft the gap" : `Draft the ${mine.length} gaps`}</SeriesDraftPill>
            ) : (
              <SeriesDraftPill href={next.href} icon="plus">{mine.length === 1 ? `Plan ${next.line.replace(" has no post", "").toLowerCase()}` : `Plan the next of ${mine.length} gaps`}</SeriesDraftPill>
            )
          ) : undefined
        }
      />
    );
  }
  return null;
}
