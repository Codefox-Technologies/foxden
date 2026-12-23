import type { AccessScope } from "@/lib/access/boards";
import { DomainError, notFound } from "@/lib/core/errors";
import { loadTypeDefs } from "@/lib/core/defs";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import { compileCondition, validateCondition } from "@/lib/core/query/compile";
import { compileContextFor } from "@/lib/core/query/list";
import type { Condition, Operand } from "@/lib/core/query/ast";
import type { FieldDef, FieldTypeKey, Id, ObjectTypeDef } from "@/lib/core/types";
import { isUuid } from "@/lib/ids";
import type { Tx } from "@/lib/db/tx";
import type {
  ChartDef, Metric, NumberDef, NumberUnit, ProgressDef, TableDef, TimelineDef, WidgetDefinition, WidgetKind, WidgetSource, WorkloadDef,
} from "./types";
import { WIDGET_KINDS, WIDGET_WIDTHS, type WidgetWidth } from "./types";
import { rolesOf } from "@/lib/core/roles";

/**
 * The stored source carries the filter per object type (stage / choice ids differ per type), so it
 * survives relabelling on every type the widget spans.
 */
export interface StoredSource extends WidgetSource { compiled: Record<Id, Condition | null> }
export type Stored<D extends WidgetDefinition> = D extends WidgetDefinition ? Omit<D, "source"> & { source: StoredSource } : never;
/**
 * `stale`: a conversion its owner acknowledged changed a field this widget names; it shows the fixed
 * BROKEN message until re-saved, never a silently wrong number.
 */
export type StoredDefinition = Stored<WidgetDefinition> & { stale?: true };

export const invalid = (m: string) => new DomainError("validation", m);

export const MAX_BOARDS = 50;
export const MAX_WIDGETS = 30;
export const MAX_DASHBOARD_BOARDS = 200;
/** As JSON. */
export const MAX_FILTER_BYTES = 16_000;
export const MAX_WORKLOAD_WEEKS = 12;
export const EFFORT_TYPES: readonly FieldTypeKey[] = ["number", "duration"];
export const NUMERIC_TYPES: readonly FieldTypeKey[] = ["number", "currency", "percent", "duration", "rating"];
export const GROUP_TYPES: readonly FieldTypeKey[] = ["status", "select", "multi_select", "tags", "person", "people", "team", "checkbox", "date", "datetime"];
export const GROUP_ATTRS = ["board", "created_by", "updated_by", "created_at", "updated_at"] as const;
export const DATE_TYPES: readonly FieldTypeKey[] = ["date", "datetime", "date_range"];
export const TABLE_ATTRS = ["number", "title", "board", "created_at", "updated_at"] as const;
const ATTR_LABELS: Record<string, string> = { number: "ID", title: "Title", board: "Board", created_at: "Created", updated_at: "Updated" };
const NOT_A_COLUMN: readonly FieldTypeKey[] = ["link", "dependency", "file", "signature", "location", "button", "long_text"];

export function liveField(defs: ObjectTypeDef, key: string): FieldDef | undefined {
  return defs.fields.find((f) => f.key === key && !f.archivedAt && !f.conversionId);
}

/** Else `validation`, with no names of the type in the message. */
export function fieldOfType(defs: ObjectTypeDef, key: unknown, types: readonly FieldTypeKey[], what: string): FieldDef {
  const f = typeof key === "string" ? liveField(defs, key) : undefined;
  if (!f || !(types.includes(f.type) || (types === NUMERIC_TYPES && numericComputed(f))) || (fieldType(f.type).storage === "column" && !f.columnName)) throw invalid(`Pick ${what} that every chosen board has.`);
  return f;
}

/** A number or money result. Its operand is always the masked expression (evaluate.ts `metricSelect`). */
export const numericComputed = (f: FieldDef): boolean =>
  isComputed(f) && (f.options.resultType === "number" || f.options.resultType === "currency");

/** A number field's unit: its currency, percent, or none. */
export function unitOf(f: FieldDef): NumberUnit | undefined {
  if (f.type === "currency" || (isComputed(f) && f.options.resultType === "currency")) return { currency: f.options.currency ?? "GBP" };
  if (f.type === "percent") return { percent: true };
  return undefined;
}
export const unitKey = (u: NumberUnit | undefined): string => (u?.currency ? `cur:${u.currency}` : u?.percent ? "pct" : "");

/** For the dashboard-wide cap. */
export const boardsOf = (d: { source: { boardIds: string[] } }): number => d.source.boardIds.length;

function metricOf(raw: unknown, typeDefs: ObjectTypeDef[]): Metric {
  const m = raw as Partial<Metric> | undefined;
  if (!m || m.agg === "count") return { agg: "count" };
  if (m.agg !== "sum" && m.agg !== "avg") throw invalid("A widget counts, sums or averages.");
  const field = (m as { field?: unknown }).field;
  for (const d of typeDefs) fieldOfType(d, field, NUMERIC_TYPES, "a number field");
  const units = new Set(typeDefs.map((t) => unitKey(unitOf(liveField(t, field as string)!))));
  if (units.size > 1) throw invalid("Those boards keep that field in different currencies or units, so it can't be added up across them.");
  return { agg: m.agg, field: field as string };
}

const NO_BOARD = "00000000-0000-0000-0000-000000000000";

/**
 * `strict` (saving, as the author): a key the author can't read is a validation error. `drop` (viewing): a
 * key the viewer can't read becomes an id that matches no board, so the widget omits it instead of
 * erroring.
 */
export function resolveBoardKeys(c: Condition | null, scope: AccessScope, mode: "strict" | "drop"): Condition | null {
  if (!c || typeof c !== "object") return c;
  const byKey = (k: unknown): unknown => {
    if (typeof k !== "string" || isUuid(k)) return k;
    for (const b of scope.boards.values()) if (b.key === k && scope.grants.has(b.id)) return b.id;
    if (mode === "strict") throw invalid(`There's no board "${k}" you can see.`);
    return NO_BOARD;
  };
  const x = c as unknown as Record<string, unknown>;
  if (Array.isArray(x.all)) return { all: x.all.map((y) => resolveBoardKeys(y as Condition, scope, mode)!) };
  if (Array.isArray(x.any)) return { any: x.any.map((y) => resolveBoardKeys(y as Condition, scope, mode)!) };
  if (x.not) return { not: resolveBoardKeys(x.not as Condition, scope, mode)! };
  const left = x.left as { attr?: string } | undefined;
  if (left?.attr !== "board" || !("right" in x)) return c;
  return { ...x, right: Array.isArray(x.right) ? x.right.map(byKey) : byKey(x.right) } as unknown as Condition;
}

/** Boards the AUTHOR reads, else not_found, never forbidden. */
async function sourceOf(tx: Tx, scope: AccessScope, raw: unknown): Promise<{ source: StoredSource; typeDefs: ObjectTypeDef[] }> {
  const s = (raw ?? {}) as Partial<WidgetSource>;
  if (!Array.isArray(s.boardIds) || !s.boardIds.length) throw invalid("Pick at least one board.");
  const boardIds = [...new Set(s.boardIds)];
  if (boardIds.length > MAX_BOARDS) throw invalid(`A widget covers at most ${MAX_BOARDS} boards.`);
  const types = new Map<Id, ObjectTypeDef>();
  for (const id of boardIds) {
    if (typeof id !== "string" || !isUuid(id)) throw notFound("board");
    const b = scope.boards.get(id);
    if (!b || !scope.grants.has(id) || b.archivedAt) throw notFound("board");
    if (!types.has(b.objectTypeId)) types.set(b.objectTypeId, await loadTypeDefs(tx, b.objectTypeId));
  }
  if (s.filter !== undefined && s.filter !== null && (typeof s.filter !== "object" || Array.isArray(s.filter))) throw invalid("A filter must be a condition.");
  if (JSON.stringify(s.filter ?? null).length > MAX_FILTER_BYTES) throw invalid("That filter is too large.");
  // As the AUTHOR reads them, so no viewer's grants can break the widget.
  const filter = resolveBoardKeys((s.filter ?? null) as Condition | null, scope, "strict");
  const compiled: Record<Id, Condition | null> = {};
  for (const defs of types.values()) {
    const cc = await compileContextFor(tx, scope, defs);
    compiled[defs.id] = filter ? validateCondition(filter, defs, "state", cc.lookup) : null;
    // A dry compile, so a value that can never match its field is refused now, not BROKEN at view time.
    if (compiled[defs.id]) compileCondition(cc, compiled[defs.id]!, "r");
  }
  return { source: { boardIds, filter, compiled }, typeDefs: [...types.values()] };
}

function groupByOf(raw: unknown, typeDefs: ObjectTypeDef[]): Operand {
  const g = raw as Operand | undefined;
  if (g && "attr" in g) {
    if (!(GROUP_ATTRS as readonly string[]).includes(g.attr)) throw invalid("That can't be used to group a chart.");
    return { attr: g.attr };
  }
  if (!g || typeof g.field !== "string") throw invalid("Pick what the chart groups by.");
  for (const d of typeDefs) fieldOfType(d, g.field, GROUP_TYPES, "a field to group by");
  return { field: g.field };
}

const isDateOperand = (g: Operand, typeDefs: ObjectTypeDef[]) =>
  "attr" in g ? g.attr === "created_at" || g.attr === "updated_at"
    : typeDefs.some((d) => ["date", "datetime"].includes(liveField(d, g.field)!.type));

function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw invalid(`Use a whole number from ${lo} to ${hi}.`);
  return v;
}

/** For the author; returns the stored form. */
export async function validateWidget(tx: Tx, scope: AccessScope, kind: WidgetKind, raw: unknown): Promise<StoredDefinition> {
  const stored = await validateKind(tx, scope, kind, raw);
  const width = (raw as Record<string, unknown>).width;
  if (width === undefined || width === null) return stored;
  if (!WIDGET_WIDTHS.includes(width as WidgetWidth)) throw invalid("A widget is narrow, wide or the full width of the dashboard.");
  return { ...stored, width: width as WidgetWidth } as StoredDefinition;
}

async function validateKind(tx: Tx, scope: AccessScope, kind: WidgetKind, raw: unknown): Promise<StoredDefinition> {
  if (!WIDGET_KINDS.includes(kind)) throw invalid("That isn't a kind of widget.");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("A widget definition must be an object.");
  const d = raw as Record<string, unknown>;
  const { source, typeDefs } = await sourceOf(tx, scope, d.source);
  switch (kind) {
    case "number": {
      const metric = metricOf(d.metric, typeDefs);
      let unit: NumberUnit | undefined;
      if (metric.agg !== "count") {
        unit = unitOf(liveField(typeDefs[0]!, metric.field)!);
      }
      return { source, metric, ...(unit ? { unit } : {}) } satisfies Stored<NumberDef>;
    }
    case "chart": {
      const chart = d.chart ?? "bar";
      if (chart !== "bar" && chart !== "line" && chart !== "pie") throw invalid("A chart is a bar, line or pie chart.");
      const groupBy = groupByOf(d.groupBy, typeDefs);
      let bucket: ChartDef["bucket"];
      if (isDateOperand(groupBy, typeDefs)) {
        bucket = (d.bucket ?? "month") as ChartDef["bucket"];
        if (bucket !== "day" && bucket !== "week" && bucket !== "month") throw invalid("Group dates by day, week or month.");
      }
      return { source, chart, groupBy, ...(bucket ? { bucket } : {}), metric: metricOf(d.metric, typeDefs) } satisfies Stored<ChartDef>;
    }
    case "progress": {
      let key = d.statusField;
      if (key === undefined && typeDefs.length === 1) {
        // Once a person has chosen one; else its only status field.
        const roles = rolesOf(typeDefs[0]!);
        const statuses = typeDefs[0]!.fields.filter((f) => f.type === "status" && !f.archivedAt);
        if (roles.chosen.status && roles.status) key = roles.status.key;
        else if (statuses.length === 1) key = statuses[0]!.key;
      }
      for (const t of typeDefs) fieldOfType(t, key, ["status"], "a status field");
      return { source, statusField: key as string } satisfies Stored<ProgressDef>;
    }
    case "table": {
      const cols = Array.isArray(d.columns) ? d.columns : [];
      const columns: string[] = [];
      for (const c of cols) {
        if (typeof c !== "string") throw invalid("Columns are field keys.");
        // Every type must have the column: no heading from a type the viewer can't see.
        const ok = (TABLE_ATTRS as readonly string[]).includes(c)
          || typeDefs.every((t) => { const f = liveField(t, c); return !!f && !NOT_A_COLUMN.includes(f.type); });
        if (!ok) throw invalid(`"${c}" can't be shown as a column.`);
        if (!columns.includes(c)) columns.push(c);
      }
      if (columns.length > 12) throw invalid("A table widget shows at most 12 columns.");
      const s = (d.sort ?? {}) as Partial<TableDef["sort"]>;
      const attr = s.attr ?? "updated_at";
      if (!["updated_at", "created_at", "title", "number"].includes(attr)) throw invalid("A table widget sorts by title, number, created or updated.");
      const dir = s.dir ?? (attr === "title" ? "asc" : "desc");
      if (dir !== "asc" && dir !== "desc") throw invalid("Sort ascending or descending.");
      const labels: Record<string, string> = {};
      for (const c of columns) labels[c] = ATTR_LABELS[c] ?? typeDefs.map((t) => liveField(t, c)).find(Boolean)!.name;
      return { source, columns, labels, sort: { attr, dir }, limit: clampInt(d.limit, 1, 50, 20) } satisfies Stored<TableDef>;
    }
    case "timeline": {
      for (const t of typeDefs) fieldOfType(t, d.dateField, DATE_TYPES, "a date field");
      if (d.endField !== undefined && d.endField !== null && d.endField !== "")
        for (const t of typeDefs) fieldOfType(t, d.endField, ["date", "datetime"], "an end date field");
      const endField = typeof d.endField === "string" && d.endField ? d.endField : undefined;
      return { source, dateField: d.dateField as string, ...(endField ? { endField } : {}), limit: clampInt(d.limit, 1, 200, 50) } satisfies Stored<TimelineDef>;
    }
    case "workload": {
      for (const t of typeDefs) {
        fieldOfType(t, d.personField, ["person", "people"], "a person field");
        fieldOfType(t, d.dateField, DATE_TYPES, "a date field");
        fieldOfType(t, d.effortField, EFFORT_TYPES, "an effort field (hours or a duration)");
      }
      return {
        source, personField: d.personField as string, dateField: d.dateField as string, effortField: d.effortField as string,
        weeks: clampInt(d.weeks, 1, MAX_WORKLOAD_WEEKS, 4), openOnly: d.openOnly !== false,
      } satisfies Stored<WorkloadDef>;
    }
  }
}
