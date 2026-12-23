"use client";

import type { ReactNode } from "react";
import { cx } from "./cx";
import { Timeline, TimelineEvent } from "./Timeline";
import { useReaderTime } from "./ReaderTimeline";
import type { ActivityLogColumn, ActivityLogEntry } from "./ActivityLog";
import type { TimeMessages } from "./messages/time";

/**
 * An activity log drawn as a timeline: newest first, a heading a day, whoever acted under what they did, the record
 * on a muted line, anything more in a Details fold. `ActivityLog`'s timeline view; a client island for the
 * reader's time zone and clock (`useReaderTime`): the server paints UTC with plain dates, and the browser repaints in
 * the reader's zone, with Today and Yesterday, once hydrated (as Pampas' feed does).
 */
export function ActivityTimeline({ entries, columns = [], showWho = true, timeZone, zone = true, detailsLabel, filters, empty, loading, words, className }: {
  /** The page of entries, newest first. */
  entries: readonly ActivityLogEntry[];
  /** The product's own columns; each entry's cells join its Details fold under these labels, unless a column is the table's alone. */
  columns?: readonly ActivityLogColumn[];
  /** Draws whoever acted; false for a log that is one person's own. */
  showWho?: boolean;
  /** IANA zone for the day headings and times; omitted, the reader's own after hydration. */
  timeZone?: string;
  /** Names the zone above the events; false where the page says it once. Defaults to true. */
  zone?: boolean;
  /** The fold's summary; defaults to Details. */
  detailsLabel?: string;
  /** Above the events. */
  filters?: ReactNode;
  /** Drawn, already rendered, when there are no entries. */
  empty?: ReactNode;
  /** Drawn, already rendered, in place of the events while the first page loads. */
  loading?: ReactNode;
  /** The time family's words. */
  words?: Partial<TimeMessages>;
  /** Additional classes on the timeline. */
  className?: string;
}) {
  const { zone: reader, today } = useReaderTime();
  if (loading != null) return <div className={cx("fx-timeline-frame", className)}>{filters != null && <div className="fx-timeline-filters">{filters}</div>}{loading}</div>;
  return <Timeline order="descending" groupBy="day" timeZone={timeZone ?? reader} today={today} zone={zone} filters={filters} empty={empty} words={words} className={className}>
    {entries.map(entry => {
      const who = showWho ? entry.who : undefined;
      const machine = who?.kind === "agent" || who?.kind === "machine";
      const cells = columns.flatMap((column, index) => (column.inTimeline ?? true) !== true || entry.cells?.[index] == null ? [] : [{ label: column.label, cell: entry.cells[index] }]);
      const beside = columns.flatMap((column, index) => column.inTimeline !== "line" || entry.cells?.[index] == null ? [] : [<span key={column.label} className="fx-activity-beside">{entry.cells[index]}</span>]);
      const body = entry.details != null || cells.length > 0 ? <>
        {entry.details}
        {cells.length > 0 && <dl className="fx-activity-cells">{cells.map(({ label, cell }) => <div key={label}><dt>{label}</dt><dd>{cell}</dd></div>)}</dl>}
      </> : null;
      return <TimelineEvent
        key={entry.id}
        at={entry.at}
        title={<><span className="fx-activity-what">{entry.what}{beside}</span>{entry.detail != null && <span className="fx-activity-detail">{entry.detail}</span>}</>}
        by={who ? { name: who.name, hue: who.hue, person: who.person, image: who.image } : undefined}
        machine={machine}
        fold={body ? true : undefined}
        foldLabel={detailsLabel ?? "Details"}
      >
        {body}
      </TimelineEvent>;
    })}
  </Timeline>;
}
