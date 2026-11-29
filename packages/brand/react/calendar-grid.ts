import { splitISO } from './date-parse.ts';
import { rove } from './overlay.ts';
import { DATE_MESSAGES, logicalKey, type LocaleDirection } from './locale-defaults.ts';

/** UTC arithmetic for calendar days, never instants. Bounds are inclusive.
 * Grid movement may visit unavailable days to announce why they cannot be picked.
 */
export type DateRange = { from?: string; to?: string };
export type DisabledDates = readonly string[] | ((iso: string) => boolean);
export interface DateBounds { min?: string; max?: string; disabledDates?: DisabledDates }
export const weekStart = (start = 1) => ((Math.trunc(start) % 7) + 7) % 7;
export const startOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`;
export function addDays(iso: string, amount: number): string {
  const p = splitISO(iso);
  if (!p) return iso;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + amount));
  return d.getUTCFullYear() < 1000 ? '1000-01-01' : d.getUTCFullYear() > 9999 ? '9999-12-31' : d.toISOString().slice(0, 10);
}
export function addMonths(iso: string, amount: number): string {
  const p = splitISO(iso);
  if (!p) return iso;
  const first = new Date(Date.UTC(p.year, p.month - 1 + amount, 1));
  if (first.getUTCFullYear() < 1000) return '1000-01-01';
  if (first.getUTCFullYear() > 9999) return '9999-12-31';
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.toISOString().slice(0, 8)}${String(Math.min(p.day, last)).padStart(2, '0')}`;
}
export function clampDate(iso: string, min?: string, max?: string): string {
  return min && iso < min ? min : max && iso > max ? max : iso;
}
export function isDateDisabled(iso: string, { min, max, disabledDates }: DateBounds = {}): boolean {
  return !splitISO(iso) || !!(min && iso < min || max && iso > max) || (typeof disabledDates === 'function' ? disabledDates(iso) : !!disabledDates?.includes(iso));
}
export function monthWeeks(month: string, weekStartsOn = 1): Array<Array<{ iso: string; inMonth: boolean }>> {
  const p = splitISO(startOfMonth(month));
  if (!p) return [];
  const lead = (new Date(Date.UTC(p.year, p.month - 1, 1)).getUTCDay() - weekStart(weekStartsOn) + 7) % 7;
  const count = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((lead + count) / 7) }, (_, row) => Array.from({ length: 7 }, (_, col) => {
    const iso = addDays(startOfMonth(month), row * 7 + col - lead);
    return { iso, inMonth: iso.slice(0, 7) === month.slice(0, 7) };
  }));
}
/** Under rtl the week runs from the right, so ArrowLeft is the next day. */
export function moveDate(iso: string, input: string, { weekStartsOn = 1, shiftKey = false, min, max, direction = 'ltr' }: { weekStartsOn?: number; shiftKey?: boolean; min?: string; max?: string; direction?: LocaleDirection } = {}): string | null {
  let next: string;
  const key = logicalKey(input, direction);
  const weekday = (new Date(`${iso}T00:00:00Z`).getUTCDay() - weekStart(weekStartsOn) + 7) % 7;
  const arrows: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  if (key in arrows) next = addDays(iso, arrows[key]!);
  else if (key === 'PageUp' || key === 'PageDown') next = addMonths(iso, (key === 'PageUp' ? -1 : 1) * (shiftKey ? 12 : 1));
  else if (key === 'Home' || key === 'End') next = addDays(iso, rove(key, 7, weekday, false)! - weekday);
  else return null;
  return clampDate(next, min, max);
}
export function orderRange(range: DateRange): DateRange {
  return range.from && range.to && range.from > range.to ? { from: range.to, to: range.from } : range;
}
export function pickRange(range: DateRange, iso: string): DateRange {
  return !range.from || range.to ? { from: iso } : orderRange({ from: range.from, to: iso });
}
export function rangeLength(range: DateRange): number {
  const { from, to } = orderRange(range);
  return from && to && splitISO(from) && splitISO(to) ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 : 0;
}
export function rangeAllowed(range: DateRange, bounds: DateBounds = {}): boolean {
  const { from, to } = orderRange(range);
  if (!from || isDateDisabled(from, bounds) || to && isDateDisabled(to, bounds)) return false;
  if (!to || !bounds.disabledDates) return true;
  for (let day = from; day < to; day = addDays(day, 1)) if (isDateDisabled(day, bounds)) return false;
  return true;
}
export type Period = 'today' | 'this_week' | 'last_7_days' | 'last_30_days' | 'this_month' | 'last_month' | 'this_quarter' | 'last_quarter' | 'this_year' | 'custom';
const PERIODS: readonly Period[] = ['today', 'this_week', 'last_7_days', 'last_30_days', 'this_month', 'last_month', 'this_quarter', 'last_quarter', 'this_year', 'custom'];
/** The presets in order, named from a dictionary of preset names (English by default). */
export function periodOptions(names: Record<string, string> = DATE_MESSAGES.periods): ReadonlyArray<{ value: Period; label: string }> {
  return PERIODS.map(value => ({ value, label: names[value] ?? DATE_MESSAGES.periods[value]! }));
}
export const PERIOD_OPTIONS = periodOptions();
export function periodRange(period: string, today: string, weekStartsOn = 1): DateRange {
  const month = startOfMonth(today);
  if (period === 'today') return { from: today, to: today };
  if (period === 'last_7_days' || period === 'last_30_days') return { from: addDays(today, period === 'last_7_days' ? -6 : -29), to: today };
  if (period === 'this_week') { const from = moveDate(today, 'Home', { weekStartsOn })!; return { from, to: addDays(from, 6) }; }
  if (period === 'this_month') return { from: month, to: addDays(addMonths(month, 1), -1) };
  if (period === 'last_month') return { from: addMonths(month, -1), to: addDays(month, -1) };
  if (period === 'this_year') return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  if (period === 'this_quarter' || period === 'last_quarter') {
    const from = addMonths(month, -((Number(today.slice(5, 7)) - 1) % 3) - (period === 'last_quarter' ? 3 : 0));
    return { from, to: addDays(addMonths(from, 3), -1) };
  }
  return {};
}
/** hrefWith-style updates preserve filters and anchors and discard paging. */
export function periodHref(href: string, period: string, range: DateRange = {}): string {
  const url = new URL(href, 'https://den.invalid');
  url.searchParams.set('period', period);
  for (const key of ['from', 'to', 'cursor', 'page']) url.searchParams.delete(key);
  if (period === 'custom') for (const key of ['from', 'to'] as const) if (range[key] && splitISO(range[key]!)) url.searchParams.set(key, range[key]!);
  return `${url.pathname}${url.search}${url.hash}`;
}
export function readPeriod(href: string): { period: string; range: DateRange } {
  const params = new URL(href, 'https://den.invalid').searchParams;
  const from = params.get('from'), to = params.get('to');
  return { period: params.get('period') ?? '', range: from && to && splitISO(from) && splitISO(to) ? orderRange({ from, to }) : {} };
}
