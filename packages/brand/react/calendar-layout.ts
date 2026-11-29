import { DIGITS_LOCALE } from './locale-defaults.ts';
import { addDays, monthWeeks, moveDate } from './calendar-grid.ts';

/** Timed intervals are instants with an exclusive end. All-day intervals are
 * ISO calendar dates with an exclusive end, independent of the viewing zone.
 * Geometry is wall-clock time: a repeated DST hour shares its hour lane.
 */
export type CalendarInstant = string | number | Date;
export interface CalendarInterval { id: string; start: CalendarInstant; end: CalendarInstant; allDay?: boolean }
export interface EventPlacement<T> { event: T; startMinute: number; endMinute: number; column: number; columns: number; offset: number; width: number; stack: number }
const clocks = new Map<string, Intl.DateTimeFormat>();
function clock(instant: CalendarInstant, timeZone: string): { date: string; minute: number } | null {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  let formatter = clocks.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(DIGITS_LOCALE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    clocks.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(date);
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0);
  return { date: `${part('year')}-${String(part('month')).padStart(2, '0')}-${String(part('day')).padStart(2, '0')}`, minute: part('hour') * 60 + part('minute') };
}
export function weekDays(date: string, weekStartsOn = 1): string[] {
  const first = moveDate(date, 'Home', { weekStartsOn })!;
  return Array.from({ length: 7 }, (_, index) => addDays(first, index));
}
function segment(event: CalendarInterval, date: string, timeZone: string) {
  const start = clock(event.start, timeZone), end = clock(event.end, timeZone);
  if (!start || !end || +new Date(event.end) <= +new Date(event.start) || date < start.date || date > end.date || date === end.date && end.minute === 0) return null;
  const startMinute = date === start.date ? start.minute : 0;
  let endMinute = date === end.date ? end.minute : 1440;
  // A fall-back crossing can end earlier on the wall clock than it began.
  if (endMinute <= startMinute) endMinute = Math.min(1440, startMinute + (+new Date(event.end) - +new Date(event.start)) / 60000);
  return { startMinute, endMinute };
}
export function eventsOnDay<T extends CalendarInterval>(events: readonly T[], date: string, timeZone = 'UTC'): { allDay: T[]; timed: T[] } {
  const allDay = events.filter(event => event.allDay && typeof event.start === 'string' && typeof event.end === 'string' && event.start <= date && date < event.end).sort((a, b) => String(a.start).localeCompare(String(b.start)) || a.id.localeCompare(b.id));
  const timed = events.filter(event => !event.allDay && segment(event, date, timeZone)).sort((a, b) => +new Date(a.start) - +new Date(b.start) || a.id.localeCompare(b.id));
  return { allDay, timed };
}
/** minimumMinutes reserves a readable painted footprint without changing
 * event data. The view uses 24 minutes at one pixel per minute. */
export function layoutEvents<T extends CalendarInterval>(events: readonly T[], date: string, timeZone = 'UTC', minimumMinutes = 0): EventPlacement<T>[] {
  const blocks = eventsOnDay(events, date, timeZone).timed.map(event => {
    const span = segment(event, date, timeZone)!;
    return { event, ...span, endMinute: Math.min(1440, Math.max(span.endMinute, span.startMinute + minimumMinutes)), column: 0, columns: 1, offset: 0, width: 1, stack: 1 };
  }).sort((a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute || a.event.id.localeCompare(b.event.id));
  let group: EventPlacement<T>[] = [], ends: number[] = [], groupEnd = -1;
  const finish = () => {
    // Overlaps share the slot side by side, each at least half of it: two sit
    // in halves, three or more overlap slightly. Later starts stack above, so
    // an earlier title at the top of its block stays clear.
    const columns = ends.length, width = columns > 1 ? Math.max(1 / columns, .5) : 1;
    group.forEach((block, index) => {
      block.columns = columns;
      block.offset = columns > 1 ? block.column * (1 - width) / (columns - 1) : 0;
      block.width = width;
      block.stack = index + 1;
    });
  };
  for (const block of blocks) {
    if (block.startMinute >= groupEnd) { finish(); group = []; ends = []; }
    const free = ends.findIndex(end => end <= block.startMinute);
    block.column = free < 0 ? ends.length : free;
    ends[block.column] = block.endMinute;
    group.push(block);
    groupEnd = Math.max(...ends);
  }
  finish();
  return blocks;
}
export function nowPosition(now: CalendarInstant, date: string, timeZone = 'UTC'): number | null {
  const value = clock(now, timeZone);
  return value?.date === date ? value.minute / 1440 : null;
}
export function monthCells<T extends CalendarInterval>(events: readonly T[], month: string, timeZone = 'UTC', weekStartsOn = 1, maxEvents = 3) {
  return monthWeeks(month, weekStartsOn).flat().map(cell => {
    const { allDay, timed } = eventsOnDay(events, cell.iso, timeZone);
    const items = [...allDay, ...timed];
    const limit = Math.max(0, Math.trunc(maxEvents));
    return { date: cell.iso, inMonth: cell.inMonth, events: items, visible: items.slice(0, limit), more: items.slice(limit) };
  });
}
