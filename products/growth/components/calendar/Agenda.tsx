"use client";

import NextLink from "next/link";
import { Count } from "@/packages/brand/react/Notice";
import { Icon } from "@/packages/brand/react/icons";
import { NetworkMarks } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { channelsOf, entryKey, seriesLine, shownTitle, stateOf, waitsForYou, type CalendarEntry } from "./entry";
import { ItemThumb } from "./ItemThumb";
import { longDay, type PlacedDay, type SeriesGap } from "./MonthGrid";

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayShort = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  return `${d.getUTCDate()} ${SHORT[d.getUTCMonth()]}`;
};

export function Agenda({ days, today, nowMinute, accent, gaps, onOpen, empty }: {
  days: readonly PlacedDay[];
  today: string | null;
  /** Minutes into today on the person's clock, for the Now rule. */
  nowMinute: number | null;
  accent: string | null;
  gaps: readonly SeriesGap[];
  onOpen: (entry: CalendarEntry) => void;
  empty: React.ReactNode;
}) {
  const shown = days.filter((d) => d.items.length || gaps.some((g) => g.day === d.day));
  if (!shown.length) return <div className="growth-cal-agenda-empty">{empty}</div>;
  return (
    <div className="growth-cal-agenda">
      {shown.map((d) => {
        const minutes = d.items.map((i) => Number(i.time.slice(0, 2)) * 60 + Number(i.time.slice(3)));
        const nowAt = d.day === today && nowMinute !== null ? minutes.findIndex((m) => m > nowMinute) : -2;
        return (
          <section key={d.day} className="growth-cal-agenda-day" id={`day-${d.day}`} aria-label={longDay(d.day)}>
            <h2>
              {d.day === today ? "Today" : longDay(d.day).split(" ")[0]}
              <span>{dayShort(d.day)}</span>
              {d.items.length ? <Count value={d.items.length} /> : null}
            </h2>
            {d.items.map(({ entry: e, time }, i) => (
              <div key={entryKey(e)}>
                {i === nowAt ? <NowRule minute={nowMinute!} /> : null}
                <button type="button" className="growth-cal-agenda-row" data-waiting={waitsForYou(e) || undefined} onClick={() => onOpen(e)}>
                  <ItemThumb kind={e.kind} picture={e.face?.picture} line={e.face?.line} subject={e.face?.subject} accent={accent} />
                  <span className="growth-cal-agenda-main">
                    {seriesLine(e) ? <span className="growth-cal-agenda-series">{seriesLine(e)}</span> : null}
                    <span className="growth-cal-agenda-title">{shownTitle(e)}</span>
                    <span className="growth-cal-agenda-meta">
                      <span className="growth-cal-agenda-time">{time}</span>
                      <NetworkMarks channels={channelsOf(e)} size="md" />
                      <StateMark state={stateOf(e)} label={e.words} />
                    </span>
                  </span>
                </button>
              </div>
            ))}
            {nowAt === -1 ? <NowRule minute={nowMinute!} /> : null}
            {gaps
              .filter((g) => g.day === d.day)
              .map((g) => (
                <NextLink key={g.day} href={g.href} className="growth-cal-agenda-ghost">
                  <Icon name="plus" size={14} />
                  <span>
                    <b>{g.series}</b>
                    {g.line}
                  </span>
                </NextLink>
              ))}
          </section>
        );
      })}
    </div>
  );
}

function NowRule({ minute }: { minute: number }) {
  const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return (
    <div className="growth-cal-now" role="img" aria-label={`Now, ${time}`}>
      <i />
      <span>Now, {time}</span>
    </div>
  );
}

export function PhoneMonth({ days, month, today, chosen, onChoose }: {
  days: readonly PlacedDay[];
  month: string;
  today: string | null;
  chosen: string | null;
  onChoose: (day: string) => void;
}) {
  return (
    <div className="growth-cal-pmonth">
      <div className="growth-cal-pmonth-head" aria-hidden="true">
        {["M", "T", "W", "T", "F", "S", "S"].map((w, i) => (
          <span key={i}>{w}</span>
        ))}
      </div>
      <div className="growth-cal-pmonth-grid">
        {days.map((d) => (
          <button
            key={d.day}
            type="button"
            className="growth-cal-pday"
            data-out={d.day.slice(0, 7) !== month || undefined}
            data-today={d.day === today || undefined}
            data-chosen={d.day === chosen || undefined}
            aria-pressed={d.day === chosen}
            aria-label={`${longDay(d.day)}${d.items.length ? `, ${d.items.length} going out` : ""}`}
            onClick={() => onChoose(d.day)}
          >
            <span className="growth-cal-pday-n">{Number(d.day.slice(8))}</span>
            <span className="growth-cal-pday-marks" aria-hidden="true">
              {d.items.slice(0, d.items.length > 3 ? 2 : 3).map(({ entry: e }) =>
                e.face?.picture ? (
                  <i key={entryKey(e)} className="growth-cal-pday-photo" data-waiting={waitsForYou(e) || undefined} style={{ backgroundImage: `url(${e.face.picture})` }} />
                ) : (
                  <i key={entryKey(e)} className="growth-cal-pday-dot" data-state={stateOf(e)} />
                ),
              )}
              {d.items.length > 3 ? <span className="growth-cal-more">+{d.items.length - 2}</span> : null}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
