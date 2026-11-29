import { DIGITS_LOCALE, HOUSE_LOCALE } from './locale-defaults.ts';
import { TIME_MESSAGES, type TimeMessages } from './messages/time.ts';
/** Timeline geometry, with explicit clocks and calendar days in the caller's zone.
 * Inputs retain their order; feeds can read oldest or newest first. */
export type EventTime = Date | string | number;
export type TimedEvent = { at: EventTime };
export const eventTime = (at: EventTime): number => new Date(at).getTime();

/** Equal timestamps belong to the past. Descending audit feeds put now before it. */
export function nowIndex(events: readonly TimedEvent[], at: EventTime, order: 'ascending' | 'descending' = 'ascending'): number {
  const time = eventTime(at);
  const index = events.findIndex(event => order === 'ascending' ? eventTime(event.at) > time : eventTime(event.at) <= time);
  return index < 0 ? events.length : index;
}

export type DayGroup<T> = { key: string; label: string; events: T[]; start: number };
export function groupDays<T extends TimedEvent>(events: readonly T[], { now, timeZone = 'UTC', locale = HOUSE_LOCALE, words = TIME_MESSAGES }: { now?: EventTime; timeZone?: string; locale?: string; words?: Pick<TimeMessages, 'today' | 'yesterday'> } = {}): DayGroup<T>[] {
  const calendar = new Intl.DateTimeFormat(DIGITS_LOCALE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const key = (at: EventTime) => {
    const parts = calendar.formatToParts(eventTime(at));
    const part = (type: string) => parts.find(p => p.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  };
  const today = now === undefined ? undefined : key(now);
  const yesterday = today ? new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : undefined;
  const date = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const groups: DayGroup<T>[] = [];
  events.forEach((event, index) => {
    const day = key(event.at);
    const previous = groups.at(-1);
    if (previous?.key === day) previous.events.push(event);
    else groups.push({ key: day, label: day === today ? words.today : day === yesterday ? words.yesterday : date.format(eventTime(event.at)), events: [event], start: index });
  });
  return groups;
}
