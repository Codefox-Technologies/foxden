import { wallClock } from "@codefox/shared/calendar/business-time.ts";
import { parseTimeOfDay } from "@/lib/core/fields/time-of-day";
import { readNumber, stripUnit } from "@/lib/core/fields/units";
import { countryName } from "@/lib/core/fields/countries";
import { COLOUR_NAMES, type ChipColour } from "@/lib/core/fields/colours";
import { fieldType } from "@/lib/core/fields/registry";
import { isStorableDate } from "@/lib/core/storable";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { unguard } from "./csv";
import type { Cell } from "./sheet";

/**
 * One field value ⇄ one spreadsheet cell. The export writes what a person reads and the import reads the
 * same forms back, plus the obvious alternatives, so export then import is lossless for every importable
 * type.
 * Currency is in major units; a status or choice is its label; many values are "; "-separated; a date is
 * YYYY-MM-DD, a datetime ISO 8601, a range start/end; a person is an email, a link a display id, a
 * location "lat, lng".
 * Files, signatures and buttons have no cell form.
 */
export const LIST_SEPARATOR = "; ";
const NOT_IN_CELLS = new Set(["file", "signature", "button", "time_tracking"]);

export const cellField = (f: FieldDef) => !f.archivedAt && !NOT_IN_CELLS.has(f.type) && !f.options.inverseOf;
export const cellFields = (defs: ObjectTypeDef) => defs.fields.filter(cellField);

/** Prepared by the caller through access. */
export interface CellNames {
  principal(id: Id): string | undefined;
  team(id: Id): string | undefined;
}

export function currencyDecimals(code: string | undefined): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code ?? "GBP" }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** `links` are the readable targets' display ids. */
export function formatCell(defs: ObjectTypeDef, f: FieldDef, value: unknown, names: CellNames, links?: string[]): Cell {
  const spec = fieldType(f.type);
  if (spec.storage === "link") return links?.length ? links.join(LIST_SEPARATOR) : null;
  if (value === null || value === undefined) return f.type === "checkbox" ? false : null;
  const labelOf = (id: unknown) => f.options.choices?.find((c) => c.id === id)?.label ?? String(id);
  if (f.type === "ai" && f.options.resultType === "label") return labelOf(value);
  if (f.type === "ai" && f.options.resultType === "person") return names.principal(value as Id) ?? null;
  if ((f.type === "lookup" || f.type === "rollup") && f.options.resultType === "currency")
    return (value as number) / 10 ** currencyDecimals(f.options.currency);
  switch (f.type) {
    case "vote": return (value as Id[]).length;
    case "changed_by": return names.principal(value as Id) ?? null;
    case "country": return countryName(value as string);
    case "colour": return COLOUR_NAMES[value as ChipColour];
    case "currency": return (value as number) / 10 ** currencyDecimals(f.options.currency);
    case "status": return defs.stages.get(f.id)?.find((s) => s.key === value)?.label ?? String(value);
    case "select": return labelOf(value);
    case "multi_select": case "tags": return (value as Id[]).length ? (value as Id[]).map(labelOf).join(LIST_SEPARATOR) : null;
    case "person": return names.principal(value as Id) ?? null;
    case "people": return (value as Id[]).map((id) => names.principal(id)).filter(Boolean).join(LIST_SEPARATOR) || null;
    case "team": return names.team(value as Id) ?? null;
    case "date_range": { const r = value as { start: string; end: string }; return `${r.start}/${r.end}`; }
    case "location": { const l = value as { lat: number; lng: number }; return `${l.lat}, ${l.lng}`; }
    default: return value as Cell;
  }
}

/** Through access (records) or the directory (people, teams). */
export interface CellResolver {
  /** The workspace's timezone, for a date and time that names none. */
  zone: string;
  /** Email, or an exact, unambiguous name. */
  principal(ref: string): { id: Id } | { error: string };
  team(ref: string): { id: Id } | { error: string };
  /** Display id or exact title of a record of `typeId` the actor can read. */
  record(typeId: Id | Id[], ref: string): Promise<{ id: Id } | { error: string }>;
}

export type CellResult = { ok: true; value: unknown } | { ok: false; message: string };
const good = (value: unknown): CellResult => ({ ok: true, value });
const bad = (message: string): CellResult => ({ ok: false, message });

const TRUE = new Set(["true", "yes", "y", "1", "x", "✓", "✔", "on"]);
const FALSE = new Set(["false", "no", "n", "0", "off", ""]);

function isoDate(d: Date): string {
  // Excel date cells arrive as UTC midnight of the shown day.
  return d.toISOString().slice(0, 10);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Day first ("25/12/26", "25-Dec-26"), as YYYY-MM-DD; anything else as it came. */
function readDay(s: string): string {
  const m = /^(\d{1,2})([/. -])(\d{1,2}|[a-z]{3,9})\2(\d{4}|\d{2})$/i.exec(s);
  if (!m) return s;
  const month = /\d/.test(m[3]!) ? m[3]! : String(MONTHS.indexOf(m[3]!.slice(0, 3).toLowerCase()) + 1);
  return `${m[4]!.padStart(4, "20")}-${month.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
}

/** A date and a time (none: midnight), or null when it isn't one. */
function readWallClock(s: string, zone: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2}|\d{1,2}([/. -])\w+\2\d{2,4})(?:(?:T|,?\s+)(\d.*))?$/i.exec(s);
  const day = m && readDay(m[1]!);
  const time = m && (m[3] === undefined ? "00:00" : parseTimeOfDay(m[3]));
  return day && time && isStorableDate(day) ? wallClock(day, time, zone).toISOString() : null;
}
const ZONED = /\d:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i;

/** With the CSV formula guard undone. */
function text(c: Cell, csv: boolean): string {
  if (c === null) return "";
  if (c instanceof Date) return c.toISOString();
  return typeof c === "string" ? (csv ? unguard(c.trim()) : c.trim()) : String(c);
}

function splitList(s: string): string[] {
  return s.split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
}

/** Only translates what a person wrote; validating the value stays in the command. */
export async function parseCell(defs: ObjectTypeDef, f: FieldDef, c: Cell, r: CellResolver, csv = true): Promise<CellResult> {
  const raw = f.type === "long_text" && typeof c === "string" ? (csv ? unguard(c) : c) : text(c, csv);
  const empty = raw === "";
  switch (f.type) {
    case "time": case "country": case "colour": case "world_clock":
      if (f.type === "time" && c instanceof Date) return good(raw.slice(11, 16)); // An Excel time cell
      return good(empty ? null : raw);
    case "checkbox": {
      if (typeof c === "boolean") return good(c);
      const s = raw.toLowerCase();
      if (TRUE.has(s)) return good(true);
      if (FALSE.has(s)) return good(false);
      return bad(`"${raw}" isn't yes or no.`);
    }
    case "number": case "percent": case "duration": case "rating":
      if (empty) return good(null);
      if (typeof c === "number") return good(c);
      const number = readNumber(stripUnit(raw, f.options.unit));
      return Number.isFinite(number) ? good(number) : bad(`"${raw}" isn't a number.`);
    case "currency": {
      if (empty) return good(null);
      const n = typeof c === "number" ? c : readNumber(raw.replace(/\s/g, "").replace(/^[^\d.,-]+/, ""));
      if (!Number.isFinite(n)) return bad(`"${raw}" isn't an amount.`);
      const minor = n * 10 ** currencyDecimals(f.options.currency);
      const rounded = Math.round(minor);
      if (Math.abs(minor - rounded) > 1e-6) return bad(`"${raw}" has more decimal places than ${f.options.currency ?? "GBP"} allows.`);
      return good(rounded);
    }
    case "date":
      if (c instanceof Date) return good(isoDate(c));
      return good(empty ? null : readDay(raw));
    case "datetime": {
      if (empty) return good(null);
      // What the clock says where the team works: never UTC, nor this server's zone.
      const at = c instanceof Date ? readWallClock(raw.slice(0, 16), r.zone) : ZONED.test(raw) ? raw : readWallClock(raw, r.zone);
      return at ? good(at) : bad(`"${raw}" isn't a date and time.`);
    }
    case "date_range": {
      if (empty) return good(null);
      const [start, end] = raw.split(/\s*(?:\/|–|\u2014| to )\s*/);
      return start && end ? good({ start, end }) : bad(`"${raw}" isn't a date range (start/end).`);
    }
    case "location": {
      if (empty) return good(null);
      const m = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
      return m ? good({ lat: Number(m[1]), lng: Number(m[2]) }) : bad(`"${raw}" isn't a latitude, longitude.`);
    }
    case "status": {
      if (empty) return good(null);
      const s = (defs.stages.get(f.id) ?? []).find((x) => !x.archivedAt && (x.key === raw || x.label.toLowerCase() === raw.toLowerCase()));
      return s ? good(s.key) : bad(`"${raw}" isn't a stage of ${f.name}.`);
    }
    case "select":
      return good(empty ? null : raw); // The registry matches labels
    case "multi_select": case "tags": {
      if (empty) return good(null);
      const labels = new Set(f.options.choices?.map((ch) => ch.label.toLowerCase()));
      const parts = splitList(raw);
      if (!labels.has(raw.toLowerCase())) return good(parts);
      if (parts.length > 1 && parts.every((part) => labels.has(part.toLowerCase())))
        return bad(`"${raw}" is ambiguous. It matches both one label and several choices.`);
      return good([raw]);
    }
    case "person": case "people": {
      if (empty) return good(null);
      const refs = f.type === "person" ? [raw] : splitList(raw);
      const ids: Id[] = [];
      for (const ref of refs) {
        const hit = r.principal(ref);
        if ("error" in hit) return bad(hit.error);
        ids.push(hit.id);
      }
      return good(f.type === "person" ? ids[0] : ids);
    }
    case "team": {
      if (empty) return good(null);
      const hit = r.team(raw);
      return "error" in hit ? bad(hit.error) : good(hit.id);
    }
    case "link": case "dependency": {
      if (empty) return good(null);
      const ids: Id[] = [];
      for (const ref of splitList(raw)) {
        const hit = await r.record(f.options.targetBoardIds ?? f.options.targetObjectTypeId!, ref);
        if ("error" in hit) return bad(hit.error);
        ids.push(hit.id);
      }
      return good(ids);
    }
    default:
      return good(empty ? null : raw);
  }
}
