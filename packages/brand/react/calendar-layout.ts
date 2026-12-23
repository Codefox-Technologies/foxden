import { DIGITS_LOCALE } from './locale-defaults.ts';
import { monthWeeks } from './calendar-grid.ts';

/**
 * Timed intervals are instants, all-day ones ISO dates, both with an exclusive end. Geometry is wall-clock time: a
 * repeated DST hour shares its hour lane.
 */
export type CalendarInstant = string | number | Date;
export interface CalendarInterval { id: string; start: CalendarInstant; end: CalendarInstant; allDay?: boolean }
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
export function monthCells<T extends CalendarInterval>(events: readonly T[], month: string, timeZone = 'UTC', weekStartsOn = 1, maxEvents = 3) {
  return monthWeeks(month, weekStartsOn).flat().map(cell => {
    const { allDay, timed } = eventsOnDay(events, cell.iso, timeZone);
    const items = [...allDay, ...timed];
    const limit = Math.max(0, Math.trunc(maxEvents));
    return { date: cell.iso, inMonth: cell.inMonth, events: items, visible: items.slice(0, limit), more: items.slice(limit) };
  });
}
