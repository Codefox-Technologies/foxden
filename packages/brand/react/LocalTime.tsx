"use client";

import { useSyncExternalStore, type ComponentProps } from 'react';
import { clockTime, formatDate, formatDateTime, formatRelativeTime } from '../../shared/src/format/index';
import { cx } from './cx';
import { useLocale } from './locale';
import { HOUSE_LOCALE } from './locale-defaults';
import { TIME_MESSAGES, type TimeMessages } from './messages/time';
import { localTimeDate } from './local-time-date';

/**
 * The server never reads the clock or its local zone. One subscribed clock upgrades relative labels after
 * hydration and refreshes them once a minute.
 */
export type LocalTimeFormat = 'relative' | 'time' | 'date' | 'datetime';
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (!timer) timer = setInterval(() => { for (const notify of listeners) notify(); }, 60_000);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { clearInterval(timer); timer = undefined; }
  };
};
const serverSnapshot = () => null;
const clientSnapshot = () => Math.floor(Date.now() / 60_000) * 60_000;

export interface LocalTimeProps extends Omit<ComponentProps<'time'>, 'dateTime' | 'children'> {
  /** Instant as a Date, parseable string or epoch milliseconds; unzoned ISO date-times mean UTC. */
  at: Date | string | number;
  /** This event already happened. Treat a time inside the current clock minute as just now. */
  past?: boolean;
  /** Displayed time format; defaults to datetime. */
  format?: LocalTimeFormat;
  /** IANA time zone; omission uses UTC on the server and the device's zone after hydration. */
  tz?: string;
  /**
   * Name the zone after a time of day (the default). `false` leaves it to the page, which says it once with
   * `LocalZone` (a list of times with the same zone on every row): the tooltip still holds the exact time and zone.
   */
  zone?: boolean;
}
export { localTimeDate };
/** Formats an instant with an absolute UTC fallback when no relative clock is supplied, in en-GB unless a locale is given. */
export function localTimeText(at: Date | string | number, format: LocalTimeFormat = 'datetime', tz = 'UTC', now: number | null = null, locale?: string, words: Pick<TimeMessages, 'unknownTime'> = TIME_MESSAGES, zone = true): string {
  const date = localTimeDate(at);
  if (!date) return words.unknownTime;
  if (format === 'relative' && now !== null) return formatRelativeTime(date, { now, ...(locale ? { locale } : {}) });
  if (format === 'date') return formatDate(date, { timeZone: tz, locale });
  if (format === 'time') return clockTime(date, { timeZone: tz, locale, zone });
  return formatDateTime(date, { timeZone: tz, locale, zone });
}
/** Hydration-safe time display with an exact-time tooltip and minute-by-minute relative updates. */
export function LocalTime({ at, past, format = 'datetime', tz, zone: sayZone = true, className, title, ...props }: LocalTimeProps) {
  const now = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  const { locale, messages } = useLocale();
  const m = messages.time;
  const zone = tz ?? (now === null ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const date = localTimeDate(at);
  const exact = date ? `${new Intl.DateTimeFormat(locale, { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date)} ${zone}` : m.unknownTime;
  const clock = past && date && now !== null ? Math.max(now, date.getTime()) : now;
  // The house locale passes nothing: the shared formatters' own defaults are what it rendered before (relative time's is en).
  return <time {...props} className={cx('fx-local-time', className)} dateTime={date?.toISOString()} title={title ?? exact}>{localTimeText(at, format, zone, clock, locale === HOUSE_LOCALE ? undefined : locale, m, sayZone)}</time>;
}
/**
 * The zone a page's times are drawn in, said once for a page whose times leave it out (`<LocalTime zone={false} />`):
 * "UTC" on the server, the device's own after hydration, or `tz` when the times are given one.
 */
export function LocalZone({ tz, ...props }: Omit<ComponentProps<'span'>, 'children'> & {
  /** The IANA zone the page's times are given in; omission is UTC on the server and the device's zone after hydration. */
  tz?: string;
}) {
  const now = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  const zone = tz ?? (now === null ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone);
  return <span {...props}>{zone}</span>;
}
