"use client";

import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { toast } from "@/packages/brand/react/Toaster";
import { WeekCard, WeekGrid } from "@/packages/brand/react/WeekGrid";
import type { MailBrand } from "@/components/moments/MonthCard";
import { NetworkMarks } from "@/components/moments/NetworkMarks";
import { StateShape } from "@/components/moments/StateMark";
import { Agenda, PhoneMonth } from "@/components/calendar/Agenda";
import { channelsOf, entryKey, newPostHref, seriesLine, shownTitle, stateOf, waitsForYou, wallOf, type CalendarEntry, type CalendarSeries } from "@/components/calendar/entry";
import { ItemDrawer } from "@/components/calendar/ItemDrawer";
import { ItemThumb } from "@/components/calendar/ItemThumb";
import { weekHours } from "@/components/calendar/week-hours";
import { MonthGrid, type PlacedDay } from "@/components/calendar/MonthGrid";
import { calendarStudio, gapsOn, type CalendarStudioProps } from "@/components/calendar/series";
import { addDays, countOnDays, periodDays, type CalendarView } from "@/lib/social/calendar-days";
import { quietLine, quietWeeks } from "@/lib/social/calendar-quiet";
import { waitingWords } from "@/lib/outward/words";

export type { CalendarEntry } from "@/components/calendar/entry";

type Move = (input: { kind: string; id: string; day: string; time: string; zone: string; fingerprint?: string }) => Promise<{ error?: string; notice?: string; fingerprint?: string }>;

const DRAWN_MS = 30 * 60_000;
const listed = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** The person's own clock, read in the browser: the server paints UTC first. */
function useViewerZone(): string {
  const [zone, setZone] = useState("UTC");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);
  return zone;
}

const intervalOf = (i: CalendarEntry) => ({ id: entryKey(i), start: i.at, end: new Date(new Date(i.at).getTime() + DRAWN_MS).toISOString() });

export function CalendarCount({ view, day, items }: { view: CalendarView; day: string; items: CalendarEntry[] }) {
  const zone = useViewerZone();
  const n = countOnDays(items.map(intervalOf), view, day, zone);
  return <>{`${n} ${n === 1 ? "item" : "items"}`}</>;
}

/** The grid's hours grow to take in every item (`weekHours`). */
const WEEK_ITEM_MINUTES = 75;
/** A thing outside the hours sits at the nearest edge, side by side with the others there. */
function placedMinutes(minutes: readonly number[], hours: { start: number; end: number }): number[] {
  const top = hours.start * 60;
  const bottom = hours.end * 60 - WEEK_ITEM_MINUTES;
  const late = minutes.filter((m) => m > bottom).length;
  let early = 0;
  let after = 0;
  // Those before the hours stack down from the top, those after up from the bottom, a card's height apart (a
  // little more than the minutes the grid gives a card, so their words are not covered).
  const step = WEEK_ITEM_MINUTES + 20;
  return minutes.map((m) => {
    if (m < top) return Math.min(bottom, top + step * early++);
    if (m > bottom) return Math.max(top, bottom - step * (late - 1 - after++));
    return m;
  });
}

/** A waiting line is tinted only when it waits for this viewer. */
const TINTS = [["draft", "Draft"], ["scheduled", "Scheduled"], ["waiting", waitingWords(true)], ["failed", "Failed"], ["other", "Out, or with someone else"]] as const;

/**
 * The server's rule decides each move; a refusal puts the item back. The drawer's Move form is the path for a
 * keyboard and a phone.
 */
export function CalendarClient({ view, day, items, empty, move, now, brand, filtered, series, free = [], studio }: {
  view: CalendarView;
  day: string;
  items: CalendarEntry[];
  empty: ReactNode;
  move: Move;
  /** The server's clock when it drew the page. */
  now: string;
  brand: MailBrand & { logo?: string | null };
  /** A filter narrows the calendar: no quiet weeks and no series' empty weeks, which count everything. */
  filtered: boolean;
  series: readonly CalendarSeries[];
  free?: ReadonlyArray<{ at: string; accountIds: string[]; labels: string[] }>;
  studio?: CalendarStudioProps | null;
}) {
  const router = useRouter();
  const zone = useViewerZone();
  const [clock, setClock] = useState<number | null>(null);
  const [moved, setMoved] = useState<Record<string, string>>({});
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => setMoved({}), [items]);

  const placedAt = (e: CalendarEntry) => moved[entryKey(e)] ?? e.at;
  const today = clock === null ? null : wallOf(new Date(clock).toISOString(), zone).day;
  const nowMinute = clock === null ? null : wallOf(new Date(clock).toISOString(), zone).minute;
  const byKey = useMemo(() => new Map(items.map((i) => [entryKey(i), i])), [items]);
  const { first, last } = periodDays(view, day);
  const days = useMemo<PlacedDay[]>(() => {
    const out: PlacedDay[] = [];
    for (let d = first; d <= last; d = addDays(d, 1)) out.push({ day: d, items: [] });
    const at = new Map(out.map((p) => [p.day, p]));
    for (const e of items) {
      const w = wallOf(placedAt(e), zone);
      at.get(w.day)?.items.push({ entry: { ...e, at: placedAt(e) }, time: w.time });
    }
    for (const p of out) p.items.sort((a, b) => a.time.localeCompare(b.time));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- placedAt reads `moved`
  }, [items, moved, zone, first, last]);

  const gaps = useMemo(() => (filtered ? [] : gapsOn(series, days.map((p) => p.day), today, zone, calendarStudio(studio))), [filtered, series, days, today, zone, items, studio]);
  const quietNotes = useMemo(() => {
    if (filtered || view !== "month" || today === null) return new Map<string, string>();
    const count = (d: string) => days.find((p) => p.day === d)?.items.length ?? 0;
    const notes = quietWeeks(days.map((p) => p.day), count, today, (d) => gaps.some((g) => g.day === d));
    return new Map([...notes].map(([d, n]) => {
      const week = days.slice(Math.floor(days.findIndex((p) => p.day === d) / 7) * 7).slice(0, 7);
      const only = week.flatMap((p) => p.items)[0];
      return [d, quietLine(n, only?.entry.kind ?? null)];
    }));
  }, [filtered, view, today, days, gaps]);

  const go = (entry: CalendarEntry, target: { day: string; time: string }, back?: { day: string; time: string }) => {
    const key = entryKey(entry);
    start(async () => {
      const done = await answerOf(move({ kind: entry.kind, id: entry.id, day: target.day, time: target.time, zone, fingerprint: entry.fingerprint ?? undefined }));
      if (done.error) {
        setMoved((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        toast(done.error, { tone: "danger" });
        return;
      }
      setOpenKey(null);
      router.refresh();
      // Undo is the same move back, by the same rule, carrying the item's fingerprint as the move left it.
      if (done.notice) toast(done.notice, { tone: "success", ...(back ? { action: { label: "Undo", onClick: () => go({ ...entry, fingerprint: done.fingerprint ?? null }, back) } } : {}) });
    });
  };

  const moveTo = (entry: CalendarEntry, target: { day: string; time: string }) => go(entry, target, wallOf(entry.at, zone));

  const drop = (key: string, toDay: string) => {
    const entry = byKey.get(key);
    if (!entry) return;
    const from = wallOf(placedAt(entry), zone);
    if (from.day === toDay) return;
    // Drawn on the new day while the server answers; its answer redraws the calendar.
    const shift = new Date(`${toDay}T00:00:00Z`).getTime() - new Date(`${from.day}T00:00:00Z`).getTime();
    setMoved((prev) => ({ ...prev, [key]: new Date(new Date(placedAt(entry)).getTime() + shift).toISOString() }));
    go(entry, { day: toDay, time: from.time }, { day: from.day, time: from.time });
  };

  const openEntry = openKey ? (byKey.get(openKey) ?? null) : null;
  const onOpen = (e: CalendarEntry) => setOpenKey(entryKey(e));
  const nothing = !items.length;
  const monthKey = day.slice(0, 7);
  const timeDays = view === "day" ? days.filter((d) => d.day === day) : days;
  const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  // At most three a day as ghosts, the rest said on a fourth.
  const ghosts = useMemo(() => {
    if (view === "month" || filtered) return [];
    const byDay = new Map<string, Array<{ at: string; time: string; accountIds: string[]; labels: string[] }>>();
    for (const f of free) {
      const w = wallOf(f.at, zone);
      if (!timeDays.some((d) => d.day === w.day)) continue;
      byDay.set(w.day, [...(byDay.get(w.day) ?? []), { ...f, time: w.time }]);
    }
    return [...byDay].flatMap(([d, list]) => {
      const shown = list.slice(0, 3).map((f) => ({ id: `free:${f.at}`, date: d, minute: minuteOf(f.time), content: <WeekCard ghost title={`Free: ${listed(f.labels)}`} meta={<span>{f.time} posting time</span>} href={`/posts/new?at=${encodeURIComponent(f.at)}&accounts=${f.accountIds.join(",")}`} /> }));
      const more = list.length - 3;
      const last = list[3];
      return more > 0 && last ? [...shown, { id: `free-more:${d}`, date: d, minute: minuteOf(last.time), content: <WeekCard ghost title={`+${more} more free ${more === 1 ? "time" : "times"}`} href={`/posts/new?at=${encodeURIComponent(last.at)}&accounts=${last.accountIds.join(",")}`} /> }] : shown;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- timeDays follows view and day
  }, [free, zone, view, filtered, day]);
  const hours = weekHours([...timeDays.flatMap((d) => d.items.map((i) => minuteOf(i.time))), ...ghosts.map((g) => g.minute)], WEEK_ITEM_MINUTES);
  const pick = chosen ?? (today !== null && today.slice(0, 7) === monthKey ? today : null);
  const agendaFrom = view === "month" ? (pick && pick > `${monthKey}-01` ? pick : `${monthKey}-01`) : first;

  return (
    <div className="growth-calendar" data-view={view} aria-busy={pending || undefined}>
      <div className="growth-cal-desk">
        {nothing ? <div className="growth-cal-empty">{empty}</div> : null}
        {view === "month" ? (
          <MonthGrid days={days} month={monthKey} today={today} brand={brand} quiet={quietNotes} gaps={gaps} onOpen={onOpen} onDrop={drop} dragging={dragging} setDragging={setDragging} label="The month's calendar" />
        ) : (
          <div
            className="growth-cal-week"
            onDragOver={(ev) => {
              if (dragging && (ev.target as HTMLElement).closest(".fx-week-col")) ev.preventDefault();
            }}
            onDrop={(ev) => {
              const col = (ev.target as HTMLElement).closest(".fx-week-col");
              if (!dragging || !col) return;
              ev.preventDefault();
              // The week grid's columns are its days, in order.
              const index = [...(col.parentElement?.querySelectorAll(":scope > .fx-week-col") ?? [])].indexOf(col);
              const target = timeDays[index]?.day;
              if (target) drop(dragging, target);
              setDragging(null);
            }}
          >
            <WeekGrid
              label={view === "week" ? "The week's calendar" : "The day's calendar"}
              timeZone={zone}
              now={now}
              startHour={hours.start}
              endHour={hours.end}
              itemMinutes={WEEK_ITEM_MINUTES}
              days={timeDays.map((d) => ({ date: d.day, count: d.items.length || undefined }))}
              items={[
                ...timeDays.flatMap((d) => {
                  const minutes = placedMinutes(d.items.map((i) => minuteOf(i.time)), hours);
                  return d.items.map(({ entry: e, time }, n) => ({
                    id: entryKey(e),
                    date: d.day,
                    minute: minutes[n]!,
                    content: (
                      <div className="growth-cal-wcard" draggable={e.movable || undefined} data-movable={e.movable || undefined} onDragStart={e.movable ? (ev) => { ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", entryKey(e)); setDragging(entryKey(e)); } : undefined} onDragEnd={() => setDragging(null)}>
                        <WeekCard
                          title={seriesLine(e) ? `${seriesLine(e)}: ${shownTitle(e)}` : e.title}
                          waiting={waitsForYou(e)}
                          label={`${e.title}, ${e.words}, ${time}`}
                          onClick={() => onOpen(e)}
                          thumb={<ItemThumb kind={e.kind} picture={e.face?.picture} line={e.face?.line} subject={e.face?.subject} accent={brand.accent} />}
                          meta={
                            <>
                              <StateShape state={stateOf(e)} />
                              <span>{time}</span>
                              <NetworkMarks channels={channelsOf(e)} size="sm" />
                              {e.face?.marks?.length ? <span>{e.face.marks.join(", ")}</span> : null}
                            </>
                          }
                        />
                      </div>
                    ),
                  }));
                }),
                ...gaps
                  .filter((g) => timeDays.some((d) => d.day === g.day))
                  .map((g) => ({ id: `gap:${g.day}`, date: g.day, minute: 9 * 60, content: <WeekCard ghost title={g.line} meta={<span>{g.series}</span>} href={g.href} /> })),
                ...ghosts,
              ]}
              onSlot={(date, minute) => {
                if (today !== null && date < today) return;
                const quarter = Math.floor(minute / 15) * 15;
                router.push(newPostHref(date, `${String(Math.floor(quarter / 60)).padStart(2, "0")}:${String(quarter % 60).padStart(2, "0")}`));
              }}
            />
          </div>
        )}
      </div>
      <div className="growth-cal-phone">
        {view === "month" ? <PhoneMonth days={days} month={monthKey} today={today} chosen={pick} onChoose={setChosen} /> : null}
        <Agenda days={timeDays.filter((d) => d.day >= agendaFrom && (view !== "month" || d.day.slice(0, 7) === monthKey))} today={today} nowMinute={nowMinute} accent={brand.accent ?? null} gaps={gaps} onOpen={onOpen} empty={empty} />
      </div>
      <div className="growth-cal-foot">
        <p className="growth-muted growth-calendar-zone">Times are {zone}.</p>
        {view === "month" ? (
          <p className="growth-cal-legend">
            {TINTS.map(([tint, words]) => (
              <span key={tint} data-tint={tint}>
                <i aria-hidden="true" />
                {words}
              </span>
            ))}
          </p>
        ) : null}
      </div>
      <ItemDrawer entry={openEntry} zone={zone} pending={pending} accent={brand.accent ?? null} logo={brand.logo ?? null} onMove={moveTo} onClose={() => setOpenKey(null)} />
    </div>
  );
}
