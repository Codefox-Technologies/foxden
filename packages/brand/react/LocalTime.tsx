"use client";

import { useSyncExternalStore, type ComponentProps } from 'react';
import { clockTime, formatDate, formatDateTime, formatRelativeTime } from '../../shared/src/format/index';
import { cx } from './cx';
import { useLocale } from './locale';
import { HOUSE_LOCALE } from './locale-defaults';
import { TIME_MESSAGES, type TimeMessages } from './messages/time';
import { localTimeDate } from './local-time-date';

/** Vulpes' hydration snapshot with Admin's absolute server fallback. The server
 * never reads the clock or its local zone. A single subscribed clock upgrades
 * relative labels after hydration and refreshes them once a minute. */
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
  /** Displayed time format; defaults to datetime. */
  format?: LocalTimeFormat;
  /** IANA time zone; omission uses UTC on the server and the device's zone after hydration. */
  tz?: string;
}
export { localTimeDate };
/** Formats an instant with an absolute UTC fallback when no relative clock is supplied, in en-GB unless a locale is given. */
export function localTimeText(at: Date | string | number, format: LocalTimeFormat = 'datetime', tz = 'UTC', now: number | null = null, locale?: string, words: Pick<TimeMessages, 'unknownTime'> = TIME_MESSAGES): string {
  const date = localTimeDate(at);
  if (!date) return words.unknownTime;
  if (format === 'relative' && now !== null) return formatRelativeTime(date, { now, ...(locale ? { locale } : {}) });
  if (format === 'date') return formatDate(date, { timeZone: tz, locale });
  if (format === 'time') return clockTime(date, { timeZone: tz, locale, zone: true });
  return formatDateTime(date, { timeZone: tz, locale, zone: true });
}
/** Hydration-safe time display with an exact-time tooltip and minute-by-minute relative updates. */
export function LocalTime({ at, format = 'datetime', tz, className, title, ...props }: LocalTimeProps) {
  const now = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  const { locale, messages } = useLocale();
  const m = messages.time;
  const zone = tz ?? (now === null ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const date = localTimeDate(at);
  const exact = date ? `${new Intl.DateTimeFormat(locale, { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date)} ${zone}` : m.unknownTime;
  // The house locale passes nothing: the shared formatters' own defaults are what it rendered before (relative time's is en).
  return <time {...props} className={cx('fx-local-time', className)} dateTime={date?.toISOString()} title={title ?? exact}>{localTimeText(at, format, zone, now, locale === HOUSE_LOCALE ? undefined : locale, m)}</time>;
}
