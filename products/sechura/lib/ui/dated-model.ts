import type { FieldDef } from "@/lib/core/types";
import type { DatedItem } from "./view-data";

/**
 * Pure and client-safe. Dates are YYYY-MM-DD in the API; engines work in Dates at LOCAL midnight with an
 * EXCLUSIVE end, so an all-day span Mon-Wed is Mon 00:00 to Thu 00:00.
 */
export interface DatedFields { start: FieldDef; end: FieldDef | null }

/** Loading stops here, with a notice. */
export const TIMELINE_CAP = 2000;
/** The first screen shows about twenty rows; reading all 2,000 up front held up the first bar. */
export const TIMELINE_FIRST = 100;
export const TIMELINE_PAGE = 200;

const pad = (n: number) => String(n).padStart(2, "0");
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function dayToLocal(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}
export function addLocalDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** [start, end). A point in time gets one day (all-day) or one hour. */
export function spanOf(item: DatedItem): { start: Date; end: Date } {
  if (item.allDay) {
    const start = dayToLocal(item.start);
    return { start, end: addLocalDays(dayToLocal(item.end ?? item.start), 1) };
  }
  const start = new Date(item.start);
  return { start, end: item.end ? new Date(item.end) : new Date(start.getTime() + 3_600_000) };
}

/** The end is only written when the item has one or was stretched into one. */
export function valuesForSpan(fields: DatedFields, item: DatedItem, start: Date, end: Date): Record<string, unknown> {
  if (fields.start.type === "date_range") return { [fields.start.key]: { start: localDay(start), end: localDay(addLocalDays(end, -1)) } };
  const stretched = item.allDay ? localDay(addLocalDays(end, -1)) > localDay(start)
    : start.getTime() === Date.parse(item.start) && end.getTime() !== spanOf(item).end.getTime();
  const hasEnd = !!fields.end && (item.end !== null || stretched);
  if (item.allDay) {
    const out: Record<string, unknown> = { [fields.start.key]: localDay(start) };
    if (hasEnd) out[fields.end!.key] = localDay(addLocalDays(end, -1));
    return out;
  }
  const out: Record<string, unknown> = { [fields.start.key]: start.toISOString() };
  if (hasEnd) out[fields.end!.key] = end.toISOString();
  return out;
}

/** By whole days (the keyboard move). */
export function shiftValues(fields: DatedFields, item: DatedItem, days: number): Record<string, unknown> {
  const { start, end } = spanOf(item);
  return valuesForSpan(fields, item, addLocalDays(start, days), addLocalDays(end, days));
}

/** Optimistic. */
export function movedItem(fields: DatedFields, item: DatedItem, values: Record<string, unknown>): DatedItem {
  const v = values[fields.start.key];
  if (fields.start.type === "date_range") { const r = v as { start: string; end: string }; return { ...item, start: r.start, end: r.end }; }
  return { ...item, start: String(v), end: fields.end && fields.end.key in values ? String(values[fields.end.key]) : item.end };
}

/** 0: none. Alt+←/→ one day, Alt+↑/↓ one week. */
export function shiftFromKey(e: { key: string; altKey: boolean; ctrlKey?: boolean; metaKey?: boolean }): number {
  if (!e.altKey || e.ctrlKey || e.metaKey) return 0;
  return ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key] ?? 0;
}
