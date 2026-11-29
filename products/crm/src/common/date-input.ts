import type { DateFormat } from "./date-format";
import { addDays as addDaysOf } from "./date-math";
import { daysIntoWeek, weekStartDay } from "./week-start";

/**
 * What a date field shows and what it posts. The field reads in the instance's
 * `date_format` (DD/MM/YYYY unless an admin chose another) and posts the
 * calendar day as `YYYY-MM-DD`, the value a native date input posted, so every
 * server action reads it exactly as before. Client-safe and pure: the field
 * (`components/date-field.tsx`) and its test both call it.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A real calendar day as `YYYY-MM-DD`, or null (31/02 is not one). */
function isoDay(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** `YYYY-MM-DD` as year, month and day; null for anything else. */
export function splitIso(iso: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return isoDay(year, month, day) ? { year, month, day } : null;
}

/** `2026-12-12` in the field's format: "12/12/2026", "12/12/2026", "2026-12-12" or "12 Dec 2026". */
export function showDay(iso: string, format: DateFormat): string {
  const parts = splitIso(iso);
  if (!parts) return "";
  const dd = String(parts.day).padStart(2, "0");
  const mm = String(parts.month).padStart(2, "0");
  if (format === "DD/MM/YYYY") return `${dd}/${mm}/${parts.year}`;
  if (format === "MM/DD/YYYY") return `${mm}/${dd}/${parts.year}`;
  if (format === "YYYY-MM-DD") return iso.trim();
  const month = MONTHS[parts.month - 1]!;
  return `${parts.day} ${month[0]!.toUpperCase()}${month.slice(1)} ${parts.year}`;
}

/**
 * What somebody typed, read in the field's format: "12/12/2026", "12.12.26",
 * "12122026" (a phone's number pad has no slash), "2026-12-12" (always
 * accepted: it is what a paste from another system says) or "12 Dec 2026". A two-digit year is this century. "" for an empty field,
 * null for text that is not a day.
 */
export function readDay(text: string, format: DateFormat): string | null {
  const value = text.trim();
  if (!value) return "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (iso) return isoDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const year = (raw: string) => (raw.length === 2 ? 2000 + Number(raw) : raw.length === 4 ? Number(raw) : NaN);
  const named = /^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{2}|\d{4})$/i.exec(value);
  if (named) {
    const month = MONTHS.indexOf(named[2]!.toLowerCase()) + 1;
    return month ? isoDay(year(named[3]!), month, Number(named[1])) : null;
  }
  // Digits alone, as a phone's number pad types them: "12122026", "121226".
  if (/^\d{6}$|^\d{8}$/.test(value)) {
    if (format === "YYYY-MM-DD") {
      const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
      return m ? isoDay(Number(m[1]), Number(m[2]), Number(m[3])) : null;
    }
    const [a, b, y] = [Number(value.slice(0, 2)), Number(value.slice(2, 4)), year(value.slice(4))];
    return format === "MM/DD/YYYY" ? isoDay(y, a, b) : isoDay(y, b, a);
  }
  const numeric = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{2}|\d{4})$/.exec(value);
  if (!numeric) return null;
  const [a, b] = [Number(numeric[1]), Number(numeric[2])];
  // Only the US order puts the month first; every other format is day first.
  return format === "MM/DD/YYYY" ? isoDay(year(numeric[3]!), a, b) : isoDay(year(numeric[3]!), b, a);
}

/** The days of a month's calendar page, from the week's first day (`business_week_start`), padded to whole weeks. */
export function monthGrid(year: number, month: number, start: number = weekStartDay()): Array<{ iso: string; inMonth: boolean }> {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const lead = daysIntoWeek(first.getUTCDay(), start);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = Math.ceil((lead + days) / 7) * 7;
  return Array.from({ length: cells }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 1, 1 - lead + i));
    return { iso: d.toISOString().slice(0, 10), inMonth: d.getUTCMonth() === month - 1 };
  });
}

/** `iso` moved by `days` (a calendar step, so no zone can shift it). */
export function addDays(iso: string, days: number): string {
  const p = splitIso(iso);
  if (!p) return iso;
  return addDaysOf(iso, days);
}
