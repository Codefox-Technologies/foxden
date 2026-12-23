import { ENTITY_KEY_RE } from "@/lib/config/keys";
import type { FieldDef, ObjectTypeDef } from "../types";

/**
 * Client-safe. Absent: no auto-scheduling, nothing pinned, and lags counted on the workspace's default
 * business calendar, else Monday to Friday.
 */
export interface BoardSchedule {
  /** Auto-scheduling: moving a record on the timeline moves the records that wait for it. */
  auto?: boolean;
  /** The dates it moves (a date or date range start, and a date end) and the dependency field it follows. */
  start?: string;
  end?: string | null;
  dependency?: string;
  /** The business calendar whose working days a lag counts (a key); absent: the workspace's default. */
  calendar?: string;
  /** A tick box field: a record with it ticked keeps its dates when what it waits for moves. */
  pin?: string;
}

const KEY = /^[a-z][a-z0-9_]{0,62}$/;
const keyOf = (v: unknown) => (typeof v === "string" && KEY.test(v) ? v : undefined);

/** Only well-formed properties survive. NULL and anything unreadable are `{}`. */
export function normaliseSchedule(raw: unknown): BoardSchedule {
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const out: BoardSchedule = {};
  if (s.auto === true) out.auto = true;
  for (const k of ["start", "dependency", "pin"] as const) { const v = keyOf(s[k]); if (v) out[k] = v; }
  if (typeof s.calendar === "string" && ENTITY_KEY_RE.test(s.calendar)) out.calendar = s.calendar;
  if (s.end === null || keyOf(s.end)) out.end = (s.end as string | null);
  return out;
}

/** Null when there is nothing in them. */
export function compactSchedule(s: BoardSchedule | null | undefined): BoardSchedule | null {
  const n = normaliseSchedule(s);
  if (!n.auto) { delete n.start; delete n.end; delete n.dependency; }
  return Object.keys(n).length ? n : null;
}

const live = (defs: ObjectTypeDef, key: string | null | undefined): FieldDef | undefined =>
  key ? defs.fields.find((f) => f.key === key && !f.archivedAt) : undefined;

/** A forward dependency field to this same type. */
export const isScheduleDependency = (defs: ObjectTypeDef, f: FieldDef | undefined): boolean =>
  !!f && f.type === "dependency" && !f.options.inverseOf && f.options.targetObjectTypeId === defs.id;

/** In words, or null. `calendars` are the workspace's live calendar keys. */
export function scheduleProblem(s: BoardSchedule, defs: ObjectTypeDef, calendars: ReadonlySet<string>): string | null {
  if (s.auto) {
    const start = live(defs, s.start);
    if (!start || (start.type !== "date" && start.type !== "date_range")) return "Auto-scheduling moves a date or date range field.";
    if (s.end) {
      const end = live(defs, s.end);
      if (!end || end.type !== "date" || start.type !== "date" || end.key === start.key) return "Auto-scheduling's end is another date field.";
    }
    if (!isScheduleDependency(defs, live(defs, s.dependency))) return "Auto-scheduling follows a dependency field between records of this board.";
  }
  if (s.pin !== undefined && live(defs, s.pin)?.type !== "checkbox") return "Fixed dates come from a tick box field.";
  if (s.calendar !== undefined && !calendars.has(s.calendar)) return `There's no business calendar ${s.calendar}.`;
  return null;
}

export const schedulesTimeline = (s: BoardSchedule | null | undefined, t: { startField: string; endField: string | null; dependencyField: string | null }): boolean =>
  !!s?.auto && s.start === t.startField && (s.end ?? null) === (t.endField ?? null) && !!t.dependencyField && s.dependency === t.dependencyField;

export function scheduleLine(board: string, s: BoardSchedule | null, fieldName: (key: string) => string): string {
  if (!s) return `Board ${board} schedules as by default: nothing moves on its own, and lags count Monday to Friday or the workspace's calendar`;
  const parts: string[] = [];
  parts.push(s.auto ? `moving a record on its timeline moves what waits for it (${fieldName(s.dependency ?? "")})` : "nothing moves on its own");
  if (s.calendar) parts.push(`working days from the calendar ${s.calendar}`);
  if (s.pin) parts.push(`records with ${fieldName(s.pin)} ticked keep their dates`);
  return `Board ${board} schedules: ${parts.join("; ")}`;
}
