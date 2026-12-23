"use client";

import { useSyncExternalStore, type Key } from 'react';
import { Timeline, TimelineEvent, type TimelineEventProps, type TimelineProps } from './Timeline';
import type { EventTime } from './timeline-state';

/**
 * A TimelineEvent's props as data, with its key. Every event here has its time; a plan's undated step
 * (`at={null}`) is drawn by Timeline itself.
 */
export type ReaderTimelineEvent = Omit<TimelineEventProps, 'timeZone' | 'zoneShown' | 'at'> & {
  /** Event time as a Date, parseable date string or Unix timestamp in milliseconds. */
  at: EventTime;
  /** Stable identity of the event among its siblings. */
  key: Key;
};

export interface ReaderTimelineProps extends Omit<TimelineProps, 'children' | 'timeZone' | 'today'> {
  /** The events in the order the timeline's `order` names, as data: a server page can hand them over. */
  events: readonly ReaderTimelineEvent[];
  /** A zone the times are stated in (a mail's own, a report period's), for a table that names one: its days and
   *  times then read in that zone on the server and in the browser alike. Omitted, the reader's own. */
  timeZone?: string;
}

const never = () => () => {};
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => 'UTC';
// The reader's clock to the minute, so the snapshot holds still between reads; the server has none.
const deviceNow = () => Math.floor(Date.now() / 60_000) * 60_000;
const serverNow = () => undefined;

/**
 * The server answers UTC and no clock, and the browser repaints with its own once hydrated, so the first paint
 * always matches the server's.
 */
export function useReaderTime(): { zone: string; today: number | undefined } {
  return { zone: useSyncExternalStore(never, deviceZone, serverZone), today: useSyncExternalStore(never, deviceNow, serverNow) };
}

/** A Timeline in the reader's own time zone, its days read against the reader's own today: UTC and plain dates on
 * the server, the device's zone with Today and Yesterday once hydrated. Events come as data, since a TimelineEvent a
 * server page renders reaches a client part already drawn, where Timeline could not read it. A table's second view
 * passes `order="descending" groupBy="day"` for newest-first rows. */
export function ReaderTimeline({ events, timeZone, ...props }: ReaderTimelineProps) {
  const { zone, today } = useReaderTime();
  return <Timeline {...props} timeZone={timeZone ?? zone} today={today}>
    {events.map(({ key, ...event }) => <TimelineEvent key={key} {...event} />)}
  </Timeline>;
}
