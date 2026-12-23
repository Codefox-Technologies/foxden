"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentProps, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { clockTime } from "../../shared/src/format/index";
import { cx } from "./cx";
import { todayInZone } from "./date-parse";
import { useLocale } from "./locale";
import { nowPlace, placeDay, topMinute, wallClock, type WeekWindow } from "./week-grid";

/**
 * For things that go out at a time, not meetings (`MonthView`). The product owns the data and the clock zone. A
 * click on an empty slot can report its day and time (`onSlot`), but a product must still offer a button for the
 * same thing.
 */
export interface WeekGridDay {
  /** The day, as an ISO date ("2026-12-03"). */
  date: string;
  /** How many things go out that day, beside its date. */
  count?: number;
  /** A closed day (the shop shut): its column is greyed. */
  closed?: boolean;
  /** A short word at the top of its column ("Showroom closed"). */
  note?: ReactNode;
  /** What the lane row says for this day ("4 welcome emails"). */
  lane?: ReactNode;
}

export interface WeekGridItem {
  /** Stays the same for one thing. */
  id: string;
  /** Its day, as an ISO date; a thing on a day not in the week is not drawn. */
  date: string;
  /** Its time on the wall clock, in minutes from midnight. */
  minute: number;
  /** What the card says and does: usually a `WeekCard`. */
  content: ReactNode;
}

export interface WeekGridProps extends Omit<ComponentProps<"div">, "children"> {
  /** The week's seven days (or as many as the product draws), in order. */
  days: readonly WeekGridDay[];
  /** The things that go out, each at its day and time. */
  items: readonly WeekGridItem[];
  /** The grid's accessible name ("Week of 30 November"). */
  label: string;
  /** The first hour at the top; defaults to 7. */
  startHour?: number;
  /** The hour at the bottom edge; defaults to 19. */
  endHour?: number;
  /** The clock now; leave out to draw no line for now and grey no day as past. */
  now?: string | number | Date;
  /** The zone the days and the line are on; defaults to the LocaleProvider's, else UTC. */
  timeZone?: string;
  /** Keep the line for now moving with the clock, minute by minute; defaults to true. */
  live?: boolean;
  /** The lane row's name, in the hour column ("Always on"); the row is drawn when a day has a lane. */
  laneLabel?: ReactNode;
  /** The pill on today's head; defaults to "Today". */
  todayLabel?: string;
  /** The minutes a card's height covers, so two things closer than that share the column; defaults to 75. */
  itemMinutes?: number;
  /** Called with the day and the minute (to 15) of a click on an empty part of a column. */
  onSlot?: (date: string, minute: number) => void;
}

const hourLabel = (hour: number, locale: string) => clockTime(`2026-01-01T${String(hour % 24).padStart(2, "0")}:00:00Z`, { timeZone: "UTC", locale });
const weekday = (date: string, locale: string) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short" }).format(new Date(`${date}T12:00:00Z`));
const dayNumber = (date: string, locale: string) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));

/** How many things before this one in a day start within 15 minutes of it: a fanned day steps each of them down a line, so their times show. */
function sameStart(placed: readonly { item: { minute: number } }[], index: number): number {
  const minute = placed[index]!.item.minute;
  return placed.slice(0, index).filter((p) => minute - p.item.minute < 15).length;
}
/** Seven days over a window of hours: heads, an all-day lane, cards at their times and a line for now. */
export function WeekGrid({ days, items, label, startHour = 7, endHour = 19, now, timeZone: zone, live = true, laneLabel, todayLabel = "Today", itemMinutes = 75, onSlot, className, style, ...props }: WeekGridProps) {
  const context = useLocale();
  const timeZone = zone ?? context.timeZone ?? "UTC";
  const { locale } = context;
  const [clock, setClock] = useState<string | number | Date | undefined>(now);
  useEffect(() => {
    setClock(now);
    if (now === undefined || !live) return;
    // The server drew the line where it was; from here it follows this device's clock.
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [now, live]);
  const hoursWindow: WeekWindow = { startHour, endHour };
  const dates = days.map((d) => d.date);
  const today = clock === undefined ? undefined : todayInZone(timeZone, new Date(clock));
  const here = clock === undefined ? null : wallClock(clock, timeZone);
  const line = nowPlace(here, dates, hoursWindow);
  const hours = Array.from({ length: endHour - startHour + 1 }, (_, i) => startHour + i);
  const lane = days.some((d) => d.lane != null);
  const slot = (date: string) => (event: MouseEvent<HTMLDivElement>) => {
    if (!onSlot || event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    onSlot(date, topMinute((event.clientY - box.top) / Math.max(1, box.height), hoursWindow));
  };
  return (
    <div {...props} className={cx("fx-week", className)} role="group" aria-label={label}
      style={{ "--fx-week-days": days.length, "--fx-week-hours": endHour - startHour, ...style } as CSSProperties}>
      <div className="fx-week-frame">
        <div className="fx-week-head">
          <span className="fx-week-corner" aria-hidden="true" />
          {days.map((day) => {
            const isToday = day.date === today;
            return (
              <div key={day.date} className="fx-week-day" data-today={isToday || undefined} data-past={(today !== undefined && day.date < today) || undefined}>
                <span>{weekday(day.date, locale)}</span>
                <b aria-current={isToday ? "date" : undefined}>{dayNumber(day.date, locale)}</b>
                {isToday && <em>{todayLabel}</em>}
                {day.count ? <i>{day.count}</i> : null}
              </div>
            );
          })}
        </div>
        {lane && (
          <div className="fx-week-lane">
            <span className="fx-week-lane-label">{laneLabel}</span>
            {days.map((day) => <span key={day.date} className="fx-week-lane-cell">{day.lane}</span>)}
          </div>
        )}
        <div className="fx-week-body">
          <div className="fx-week-hours" aria-hidden="true">
            {hours.map((hour) => <span key={hour} style={{ top: `${((hour - startHour) / Math.max(1, endHour - startHour)) * 100}%` }}>{hourLabel(hour, locale)}</span>)}
          </div>
          {days.map((day) => (
            <div key={day.date} className="fx-week-col" data-today={day.date === today || undefined} data-past={(today !== undefined && day.date < today) || undefined}
              data-closed={day.closed || undefined} data-slots={onSlot ? true : undefined} onClick={onSlot ? slot(day.date) : undefined}>
              {day.note != null && <span className="fx-week-note">{day.note}</span>}
              {placeDay(items.filter((item) => item.date === day.date), hoursWindow, itemMinutes).map(({ item, column, columns, top }, index, placed) => (
                <div key={item.id} className="fx-week-item" data-shared={columns > 3 ? "many" : columns > 1 ? columns : undefined}
                  style={{ top: `${top * 100}%`, "--fx-week-at": column, "--fx-week-of": columns, "--fx-week-stack": columns > 1 ? sameStart(placed, index) : 0 } as CSSProperties}>
                  {item.content}
                </div>
              ))}
            </div>
          ))}
          {line && clock !== undefined && (
            <div className="fx-week-now" role="img" aria-label={`Now, ${clockTime(clock, { timeZone, locale })}`}
              style={{ top: `${line.top * 100}%`, "--fx-week-today": line.column } as CSSProperties}>
              <span>{clockTime(clock, { timeZone, locale })}</span>
              <i />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface WeekCardProps {
  /** What the card is, in bold, two to four lines at most ("Bay of the week: the trade counter"). */
  title: ReactNode;
  /** The small line above the title: a state mark, the time and the channels. */
  meta?: ReactNode;
  /** A picture or a drawn thumbnail at the card's start, about 32 by 60. */
  thumb?: ReactNode;
  /** Where the card leads; leave out and pass `onClick` for a card that opens something in place. */
  href?: string;
  /** Called when the card is pressed, where it has no `href`. */
  onClick?: () => void;
  /** It waits for a person: ringed in the species' accent. */
  waiting?: boolean;
  /** A slot with nothing in it yet (a gap in a series): dashed and see-through. */
  ghost?: boolean;
  /** The card's accessible name, where the title alone does not say enough. */
  label?: string;
  /** Additional classes on the card. */
  className?: string;
}

/** The suite's card for a thing in a WeekGrid: a thumbnail, a small line of state, time and channels, and the title. */
export function WeekCard({ title, meta, thumb, href, onClick, waiting, ghost, label, className }: WeekCardProps) {
  const body = (
    <>
      {thumb != null && <span className="fx-week-card-thumb" aria-hidden="true">{thumb}</span>}
      <span className="fx-week-card-text">
        {meta != null && <span className="fx-week-card-meta">{meta}</span>}
        <span className="fx-week-card-title">{title}</span>
      </span>
    </>
  );
  const shared = { className: cx("fx-week-card", className), "data-waiting": waiting || undefined, "data-ghost": ghost || undefined, "aria-label": label };
  return href !== undefined ? <Link href={href} {...shared}>{body}</Link> : <button type="button" onClick={onClick} {...shared}>{body}</button>;
}
