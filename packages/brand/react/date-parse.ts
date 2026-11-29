/** Calendar days and wall-clock times, promoted from Fennec's date-input.
 * Never parse a calendar day in the machine's zone. Empty is '', invalid is null.
 * Four-digit years are deliberate: a typed century must never be guessed.
 */
import { DATE_MESSAGES, DIGITS_LOCALE, type DateMessages } from './locale-defaults.ts';

export type DateFormat = 'dd/mm/yyyy' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD' | 'D MMM YYYY';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

export function isoDay(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger) || year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCFullYear() === year ? `${year}-${pad(month)}-${pad(day)}` : null;
}
export function splitISO(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  return isoDay(year, month, day) ? { year, month, day } : null;
}
export function parseDate(text: string, format: DateFormat = 'dd/mm/yyyy'): string | null {
  const value = text.trim();
  if (!value) return '';
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (iso) return isoDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const named = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(value);
  if (named) {
    const month = MONTHS.findIndex(m => m.toLowerCase() === named[2]!.toLowerCase());
    return isoDay(Number(named[3]), month + 1, Number(named[1]));
  }
  if (/^\d{8}$/.test(value)) {
    if (format === 'YYYY-MM-DD') return isoDay(Number(value.slice(0, 4)), Number(value.slice(4, 6)), Number(value.slice(6)));
    const [a, b] = [Number(value.slice(0, 2)), Number(value.slice(2, 4))];
    return isoDay(Number(value.slice(4)), format === 'MM/DD/YYYY' ? a : b, format === 'MM/DD/YYYY' ? b : a);
  }
  const numeric = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4})$/.exec(value);
  if (!numeric) return null;
  const [a, b, year] = numeric.slice(1).map(Number) as [number, number, number];
  return isoDay(year, format === 'MM/DD/YYYY' ? a : b, format === 'MM/DD/YYYY' ? b : a);
}
export function formatDate(iso: string, format: DateFormat = 'dd/mm/yyyy'): string {
  const p = splitISO(iso);
  if (!p) return '';
  if (format === 'YYYY-MM-DD') return iso;
  if (format === 'D MMM YYYY') return `${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
  return format === 'MM/DD/YYYY' ? `${pad(p.month)}/${pad(p.day)}/${p.year}` : `${pad(p.day)}/${pad(p.month)}/${p.year}`;
}
export function dateProblem(text: string, format: DateFormat = 'dd/mm/yyyy', min?: string, max?: string, words: Pick<DateMessages, 'dateExample' | 'dateOnOrAfter' | 'dateOnOrBefore'> = DATE_MESSAGES): string {
  const date = parseDate(text, format);
  if (date === null) return words.dateExample(formatDate('2026-10-14', format));
  if (date && min && date < min) return words.dateOnOrAfter(formatDate(min, format));
  if (date && max && date > max) return words.dateOnOrBefore(formatDate(max, format));
  return '';
}
export function todayInZone(timeZone = 'UTC', now = new Date()): string {
  const parts = new Intl.DateTimeFormat(DIGITS_LOCALE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function parseTime(text: string): string | null {
  const value = text.trim();
  if (!value) return '';
  const match = /^(\d{1,2}):(\d{2})$/.exec(value) ?? /^(\d{2})(\d{2})$/.exec(value);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${pad(Number(match[1]))}:${match[2]}`;
}
export interface TimeBounds { min?: string; max?: string; step?: number }
export function timeProblem(text: string, { min, max }: TimeBounds = {}, words: Pick<DateMessages, 'timeExample' | 'timeAtOrAfter' | 'timeAtOrBefore'> = DATE_MESSAGES): string {
  const value = parseTime(text);
  if (value === null) return words.timeExample;
  if (value && min && value < min) return words.timeAtOrAfter(min);
  if (value && max && value > max) return words.timeAtOrBefore(max);
  return '';
}
export function stepTime(value: string, direction: number, { min = '00:00', max = '23:59', step = 15 }: TimeBounds = {}): string {
  const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const parsed = parseTime(value);
  const amount = Number.isFinite(step) && step > 0 ? Math.max(1, Math.round(step)) : 15;
  const next = parsed ? minutes(parsed) + direction * amount : minutes(min);
  const clamped = Math.max(minutes(min), Math.min(minutes(max), next));
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}
