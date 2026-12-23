"use client";

import { useState } from "react";
import { MonthCard, MonthGhostCard, type MailBrand } from "@/components/moments/MonthCard";
import { QuietWeekNote } from "@/components/moments/QuietWeekNote";
import { StateShape } from "@/components/moments/StateMark";
import { NetworkMark, channelName } from "@/components/moments/NetworkMarks";
import { channelsOf, entryKey, leadRank, newPostHref, seriesLine, shownTitle, stateOf, waitsForYou, type CalendarEntry } from "./entry";
import { NewMenu } from "./NewMenu";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export interface PlacedDay {
  day: string;
  items: Array<{ entry: CalendarEntry; time: string }>;
}

export interface SeriesGap {
  day: string;
  series: string;
  line: string;
  href: string;
  /** The gaps drawer opens on it. */
  seriesId?: string;
  /** The ghost's action ("Draft it"; "Review" for a week with a draft ready for the viewer). */
  action?: string;
}

/**
 * A thing this person may move drags to another day keeping its time; the drawer's Move form is the way
 * without dragging.
 */
export function MonthGrid({ days, month, today, brand, quiet, gaps, onOpen, onDrop, dragging, setDragging, label }: {
  days: readonly PlacedDay[];
  /** The month shown, "YYYY-MM". */
  month: string;
  today: string | null;
  brand: MailBrand;
  quiet: ReadonlyMap<string, string>;
  gaps: readonly SeriesGap[];
  onOpen: (entry: CalendarEntry) => void;
  onDrop: (key: string, day: string) => void;
  dragging: string | null;
  setDragging: (key: string | null) => void;
  label: string;
}) {
  const [over, setOver] = useState<string | null>(null);
  const homeOf = (key: string) => days.find((d) => d.items.some((i) => entryKey(i.entry) === key))?.day;
  return (
    <div className="growth-cal-month" role="group" aria-label={label} data-dragging={dragging ? "" : undefined}>
      <div className="growth-cal-month-head" aria-hidden="true">
        {WEEKDAYS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className="growth-cal-month-body" style={{ "--growth-cal-rows": days.length / 7 } as React.CSSProperties}>
        {Array.from({ length: days.length / 7 }, (_, row) => (
          <div key={row} className="growth-cal-month-row">
            {days.slice(row * 7, row * 7 + 7).map((cell, col) => {
              const d = new Date(`${cell.day}T12:00:00Z`);
              const lead = cell.items.slice().sort((a, b) => leadRank(a.entry) - leadRank(b.entry))[0];
              const rest = cell.items.filter((i) => i !== lead);
              const gap = gaps.find((g) => g.day === cell.day);
              const note = quiet.get(cell.day);
              const droppable = dragging !== null && homeOf(dragging) !== cell.day;
              return (
                <div
                  key={cell.day}
                  className="growth-cal-day"
                  data-out={cell.day.slice(0, 7) !== month || undefined}
                  data-past={(today !== null && cell.day < today) || undefined}
                  data-today={cell.day === today || undefined}
                  data-weekend={col >= 5 || undefined}
                  data-drop={over === cell.day || undefined}
                  onDragOver={(ev) => {
                    if (!droppable) return;
                    ev.preventDefault();
                    setOver(cell.day);
                  }}
                  onDragLeave={() => setOver((o) => (o === cell.day ? null : o))}
                  onDrop={(ev) => {
                    ev.preventDefault();
                    setOver(null);
                    if (dragging && droppable) onDrop(dragging, cell.day);
                    setDragging(null);
                  }}
                >
                  <div className="growth-cal-day-head">
                    <time dateTime={cell.day} className="growth-cal-day-n" title={longDay(cell.day)}>
                      {d.getUTCDate() === 1 ? `${MONTHS[d.getUTCMonth()]} 1` : d.getUTCDate()}
                    </time>
                    {cell.day === today ? <span className="growth-cal-today">Today</span> : null}
                    {today === null || cell.day >= today ? <NewMenu day={cell.day} compact label={`New on ${longDay(cell.day)}`} /> : null}
                  </div>
                  <div className="growth-cal-day-items">
                    {(lead ? [lead, ...rest] : rest).map(({ entry: e, time }) => {
                      const channels = channelsOf(e);
                      const channel = channels[0];
                      const label = [e.title, seriesLine(e), e.words, time, ...channels.map(channelName)].filter(Boolean).join(", ");
                      const action = { "aria-label": label, onClick: () => onOpen(e), ...dragProps(e, setDragging) };
                      return e.face?.picture ? (
                        <MonthCard
                          key={entryKey(e)}
                          title={shownTitle(e)}
                          state={stateOf(e)}
                          time={time}
                          channels={channels}
                          image={{ src: e.face.picture }}
                          kind="photo"
                          series={seriesLine(e)}
                          brand={brand}
                          {...action}
                        />
                      ) : (
                        <button
                          key={entryKey(e)}
                          type="button"
                          className="growth-cal-chip"
                          data-state={stateOf(e)}
                          data-waiting={waitsForYou(e) || undefined}
                          title={label}
                          {...action}
                        >
                          {channel ? <NetworkMark channel={channel} size="sm" /> : <StateShape state={stateOf(e)} />}
                          <span className="growth-cal-chip-time">{time}</span>
                          <span className="growth-cal-chip-title">{shownTitle(e)}</span>
                        </button>
                      );
                    })}
                    {!lead && gap ? <MonthGhostCard series={gap.series} line={gap.line} action={gap.action ?? "Draft it"} href={gap.href} /> : null}
                    {note ? <QuietWeekNote line={note} href={newPostHref(cell.day)} /> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const longDay = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  return `${LONG_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${LONG_MONTHS[d.getUTCMonth()]}`;
};

function dragProps(e: CalendarEntry, setDragging: (key: string | null) => void) {
  if (!e.movable) return {};
  return {
    draggable: true,
    "data-movable": "",
    onDragStart: (ev: React.DragEvent) => {
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setData("text/plain", entryKey(e));
      setDragging(entryKey(e));
    },
    onDragEnd: () => setDragging(null),
  };
}
