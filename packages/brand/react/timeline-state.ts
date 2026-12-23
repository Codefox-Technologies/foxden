import { DIGITS_LOCALE, HOUSE_LOCALE } from './locale-defaults.ts';
import { TIME_MESSAGES, type TimeMessages } from './messages/time.ts';
/** Timeline geometry, with explicit clocks and calendar days in the caller's zone.
 * Inputs retain their order; feeds can read oldest or newest first. */
export type EventTime = Date | string | number;
export type TimedEvent = { at: EventTime | null | undefined };
/** An undated event (a step not reached yet) reads as no time at all: NaN, which no comparison passes. */
export const eventTime = (at: EventTime | null | undefined): number => at == null ? Number.NaN : new Date(at).getTime();

/** Equal timestamps belong to the past. Descending audit feeds put now before it. */
export function nowIndex(events: readonly TimedEvent[], at: EventTime, order: 'ascending' | 'descending' = 'ascending'): number {
  const time = eventTime(at);
  // An undated event sits where it was placed: in an ascending plan it is still to come, so the rule goes before it.
  const index = events.findIndex(event => event.at == null ? order === 'ascending' : order === 'ascending' ? eventTime(event.at) > time : eventTime(event.at) <= time);
  return index < 0 ? events.length : index;
}

const calendars = new Map<string, Intl.DateTimeFormat>();
/** The calendar day an instant falls on in a zone, as YYYY-MM-DD: what day, week and month headings key on. */
export function calendarDay(at: EventTime, timeZone = 'UTC'): string {
  let calendar = calendars.get(timeZone);
  if (!calendar) calendars.set(timeZone, calendar = new Intl.DateTimeFormat(DIGITS_LOCALE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  const parts = calendar.formatToParts(eventTime(at));
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export type DayGroup<T> = { key: string; label: string; events: T[]; start: number };
export function groupDays<T extends TimedEvent>(events: readonly T[], { now, timeZone = 'UTC', locale = HOUSE_LOCALE, words = TIME_MESSAGES }: { now?: EventTime; timeZone?: string; locale?: string; words?: Pick<TimeMessages, 'today' | 'yesterday'> } = {}): DayGroup<T>[] {
  const key = (at: EventTime) => calendarDay(at, timeZone);
  const today = now === undefined ? undefined : key(now);
  const yesterday = today ? new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : undefined;
  // With a today to read against, an older day names its weekday and leaves this year's number out, as a feed does.
  const date = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const near = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const far = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const label = (day: string, at: EventTime) => !today ? date.format(eventTime(at)) : (day.slice(0, 4) === today.slice(0, 4) ? near : far).format(eventTime(at));
  const groups: DayGroup<T>[] = [];
  events.forEach((event, index) => {
    if (event.at == null) { groups.at(-1)?.events.push(event); return; }
    const day = key(event.at);
    const previous = groups.at(-1);
    if (previous?.key === day) previous.events.push(event);
    else groups.push({ key: day, label: day === today ? words.today : day === yesterday ? words.yesterday : label(day, event.at), events: [event], start: index });
  });
  return groups;
}

/** A heading for each calendar week (Monday first) or month a plan's events fall in, in the caller's zone. The week
 * and month that hold now read "This week" and "This month"; an undated event joins the group before it. */
export function groupPeriods<T extends TimedEvent>(events: readonly T[], by: 'week' | 'month', { now, timeZone = 'UTC', locale = HOUSE_LOCALE, words = TIME_MESSAGES }: { now?: EventTime; timeZone?: string; locale?: string; words?: Pick<TimeMessages, 'thisWeek' | 'thisMonth' | 'weekOf'> } = {}): DayGroup<T>[] {
  // The period's first day, as a UTC midnight that only stands for the calendar day.
  const start = (at: EventTime) => {
    const d = new Date(`${calendarDay(at, timeZone)}T00:00:00Z`);
    if (by === 'month') d.setUTCDate(1);
    else d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
    return d;
  };
  const current = now === undefined ? undefined : start(now).toISOString();
  const name = by === 'month'
    ? new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' })
    : new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  const groups: DayGroup<T>[] = [];
  events.forEach((event, index) => {
    if (event.at == null) { groups.at(-1)?.events.push(event); return; }
    const first = start(event.at);
    const key = first.toISOString().slice(0, 10);
    const previous = groups.at(-1);
    if (previous?.key === key) previous.events.push(event);
    else groups.push({ key, label: first.toISOString() === current ? (by === 'month' ? words.thisMonth : words.thisWeek) : by === 'month' ? name.format(first) : words.weekOf(name.format(first)), events: [event], start: index });
  });
  return groups;
}
