import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import type { AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { visibleDefs } from "@/lib/access/decision";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { Condition, Operand } from "@/lib/core/query/ast";
import { compileCondition, computedValueExpr, type CompileContext } from "@/lib/core/query/compile";
import { compileContextFor, listableBoardIds, listRecords } from "@/lib/core/query/list";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { formatMoney } from "@/components/fields/format";
import { normaliseForIndex } from "@/lib/core/normalise";
import { todayIn } from "@/lib/core/query/list";
import { loadCalendar } from "@/lib/core/capacity/commands";
import { computeWorkload, round1, type WorkItem } from "@/lib/core/capacity/math";
import { addDays } from "@/lib/core/capacity/time";
import { startOfWeek, weekStartDay } from "@/lib/core/workspace/clock";
import { readWeekStart } from "@/lib/core/workspace/settings";
import { daySpan, hoursOf, listAll, windowCondition } from "@/lib/ui/resource-views";
import {
  DATE_TYPES, EFFORT_TYPES, fieldOfType, liveField, NUMERIC_TYPES, GROUP_TYPES, resolveBoardKeys, unitKey, unitOf,
  type Stored, type StoredDefinition, type StoredSource,
} from "./model";
import type {
  ChartDef, ChartResult, Metric, NumberDef, NumberResult, ProgressDef, ProgressResult, TableDef, TableResult,
  TimelineDef, TimelineResult, WidgetError, WidgetKind, WidgetResult, WorkloadDef, WorkloadResult,
} from "./types";

/**
 * Computes a widget FOR THE VIEWER; the dashboard's owner never enters into it. No existence leaks:
 * - a board the viewer can't read contributes only records they participate in, and is never named;
 * - a type slice made only of such boards NEVER turns the widget into an error: if its definition no
 * longer compiles there it is dropped silently;
 * - error messages are fixed text; groups, columns and labels come only from what the viewer can read.
 */

interface Slice {
  /** The type as the VIEWER sees it; access decisions use `cc.defs`. */
  defs: ObjectTypeDef;
  /** Never a column, a metric or a group. */
  hiddenKeys: Set<string>;
  boardIds: Id[];
  /** The viewer reads at least one of this slice's boards. */
  visible: boolean;
  filter: Condition | null;
  cc: CompileContext;
}

export const BROKEN: WidgetError = {
  kind: "error",
  message: "This widget refers to a field or value that no longer exists. Its owner can edit it.",
};

const uuidArray = (ids: Id[]): SQL => sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
const col = (f: FieldDef): SQL => sql`r.${ident(f.columnName!)}`;

/** One per type, reused by every widget of a dashboard load. */
export type ContextCache = Map<Id, CompileContext>;

async function slicesOf(tx: Tx, scope: AccessScope, src: StoredSource, cache: ContextCache = new Map()): Promise<Slice[]> {
  const byType = new Map<Id, Id[]>();
  for (const id of src.boardIds) {
    const b = scope.boards.get(id);
    if (!b || b.archivedAt) continue;
    byType.set(b.objectTypeId, [...(byType.get(b.objectTypeId) ?? []), id]);
  }
  const out: Slice[] = [];
  for (const [typeId, boardIds] of byType) {
    const defs = await loadTypeDefs(tx, typeId);
    if (defs.archivedAt) continue;
    let cc = cache.get(typeId);
    if (!cc) cache.set(typeId, (cc = await compileContextFor(tx, scope, defs)));
    const stored = typeId in (src.compiled ?? {}) ? src.compiled[typeId]! : src.filter;
    out.push({
      defs: visibleDefs(scope, defs), hiddenKeys: new Set(defs.fields.filter((f) => scope.rules.hidden.has(f.id)).map((f) => f.key)),
      boardIds, visible: boardIds.some((b) => scope.grants.has(b)),
      // A board key the viewer can't read matches nothing, never errors.
      filter: resolveBoardKeys(stored, scope, "drop"),
      cc,
    });
  }
  return out;
}

/**
 * A `validation` fault turns the widget into BROKEN only when the viewer can read one of that slice's
 * boards; otherwise the slice is dropped silently.
 */
async function perSlice<T>(slices: Slice[], fn: (s: Slice) => Promise<T>): Promise<Array<{ s: Slice; v: T }> | WidgetError> {
  const out: Array<{ s: Slice; v: T }> = [];
  for (const s of slices) {
    try {
      out.push({ s, v: await fn(s) });
    } catch (e) {
      if (!isDomainError(e) || e.code !== "validation") throw e;
      if (s.visible) return BROKEN;
    }
  }
  return out;
}

/** The viewer's readable, live records that pass the widget's filter. */
function where(s: Slice, extra: SQL[] = []): SQL {
  const parts = [
    sql`r.board_id = ANY(${uuidArray(s.boardIds)})`,
    recordReadPredicate(s.cc.scope, s.cc.defs, "r"),
    sql`r.archived_at IS NULL`,
    ...extra,
  ];
  if (s.filter) parts.push(compileCondition({ ...s.cc, where: true }, s.filter, "r"));
  return sql.join(parts, sql` AND `);
}

function metricSelect(s: Slice, m: Metric): SQL {
  if (m.agg === "count") return sql`count(*)::text AS n, NULL::text AS s, NULL::text AS c`;
  const f = fieldOfType(s.defs, m.field, NUMERIC_TYPES, "a number field");
  // Only through the masked expression: a value with an unreadable source adds nothing.
  const c = isComputed(f) ? computedValueExpr(s.cc, f, "r") : col(f);
  return sql`count(*)::text AS n, sum(${c})::text AS s, count(${c})::text AS c`;
}

interface Agg { n: number; s: number; c: number }
const addAgg = (a: Agg, r: { n: string; s: string | null; c: string | null }): Agg =>
  ({ n: a.n + Number(r.n), s: a.s + Number(r.s ?? 0), c: a.c + Number(r.c ?? 0) });
const valueOf = (m: Metric, a: Agg): number | null =>
  m.agg === "count" ? a.n : m.agg === "sum" ? a.s : a.c ? a.s / a.c : null;

function metricSlices(slices: Slice[], d: Pick<NumberDef, "metric" | "unit">) {
  // The unit of the types the viewer READS; the saved unit only when they read none. Currencies never mix: a
  // type whose unit differs is left out, and types the viewer reads that disagree make the widget BROKEN.
  let unit = d.unit;
  let use = slices;
  if (d.metric.agg !== "count") {
    const m = d.metric;
    const unitOfSlice = (s: Slice) => { const f = liveField(s.defs, m.field); return f ? unitKey(unitOf(f)) : null; };
    const seen = new Set(slices.filter((s) => s.visible).map(unitOfSlice).filter((k): k is string => k !== null));
    if (seen.size > 1) return BROKEN;
    const want = seen.size ? [...seen][0]! : unitKey(d.unit);
    use = slices.filter((s) => { const k = unitOfSlice(s); return k === null || k === want; });
    const first = slices.find((s) => s.visible && unitOfSlice(s) !== null);
    if (first) unit = unitOf(liveField(first.defs, m.field)!);
  }
  return { use, unit };
}

async function numberWidget(tx: Tx, slices: Slice[], d: Stored<NumberDef>): Promise<NumberResult | WidgetError> {
  const compatible = metricSlices(slices, d);
  if ("kind" in compatible) return compatible;
  const { use, unit } = compatible;
  const got = await perSlice(use, async (s) =>
    (await rows<{ n: string; s: string | null; c: string | null }>(tx, sql`
      SELECT ${metricSelect(s, d.metric)} FROM ${ident(s.defs.tableName)} r WHERE ${where(s)}`))[0]!);
  if ("kind" in got) return got;
  const agg = got.reduce((a, x) => addAgg(a, x.v), { n: 0, s: 0, c: 0 });
  return { kind: "number", value: valueOf(d.metric, agg), count: agg.n, ...(unit ? { unit } : {}) };
}

type GroupKind = "stage" | "choice" | "principal" | "team" | "bool" | "date" | "board";
interface GroupPlan { key: SQL; join: SQL; kind: GroupKind; field?: FieldDef }

function groupPlan(s: Slice, g: Operand, bucket: ChartDef["bucket"], weekDay: number): GroupPlan {
  const tz = s.cc.env.timezone;
  const trunc = (e: SQL) => bucket === "week"
    ? sql`(${e}::date - ((extract(dow FROM ${e})::int - ${weekDay}::int + 7) % 7))::text`
    : sql`date_trunc(${bucket ?? "month"}, ${e})::date::text`;
  const none = sql``;
  if ("attr" in g) {
    switch (g.attr) {
      case "board": return { key: sql`r.board_id::text`, join: none, kind: "board" };
      case "created_by": case "updated_by": return { key: sql`r.${ident(g.attr)}::text`, join: none, kind: "principal" };
      case "created_at": case "updated_at": return { key: trunc(sql`(r.${ident(g.attr)} AT TIME ZONE ${tz})`), join: none, kind: "date" };
    }
    throw new Error("unreachable: validated group attribute");
  }
  const f = fieldOfType(s.defs, g.field, GROUP_TYPES, "a field to group by");
  const multi = sql`LEFT JOIN record_multi gm ON gm.record_id = r.id AND gm.field_id = ${f.id}::uuid`;
  switch (f.type) {
    case "status": return { key: sql`${col(f)}::text`, join: none, kind: "stage", field: f };
    case "select": return { key: sql`${col(f)}::text`, join: none, kind: "choice", field: f };
    case "multi_select": case "tags": return { key: sql`gm.value::text`, join: multi, kind: "choice", field: f };
    case "person": return { key: sql`${col(f)}::text`, join: none, kind: "principal" };
    case "people": return { key: sql`gm.value::text`, join: multi, kind: "principal" };
    case "team": return { key: sql`${col(f)}::text`, join: none, kind: "team" };
    case "checkbox": return { key: sql`${col(f)}::text`, join: none, kind: "bool" };
    case "date": return { key: trunc(col(f)), join: none, kind: "date" };
    case "datetime": return { key: trunc(sql`(${col(f)} AT TIME ZONE ${tz})`), join: none, kind: "date" };
  }
  throw new Error("unreachable: validated group field");
}

interface Bucket { key: string | null; label: string; agg: Agg; kind: GroupKind; colour?: string; rank?: number }

/** Only called for groups holding readable records. */
function labelOf(s: Slice, plan: GroupPlan, raw: string | null): { key: string | null; label?: string; colour?: string; rank?: number } {
  if (raw === null) return { key: null };
  switch (plan.kind) {
    case "stage": {
      const st = s.defs.stages.get(plan.field!.id)?.find((x) => x.id === raw);
      return st ? { key: `stage:${st.key}`, label: st.label, colour: st.colour, rank: st.position } : { key: null };
    }
    case "choice": {
      const at = plan.field!.options.choices?.findIndex((x) => x.id === raw) ?? -1;
      const c = at >= 0 ? plan.field!.options.choices![at] : undefined;
      return c ? { key: `choice:${c.label}`, label: c.label, ...(c.colour ? { colour: c.colour } : {}), rank: at } : { key: null };
    }
    case "board": {
      // A participant's record on a hidden board lands in "Other boards", never under the board's name or id.
      const b = s.cc.scope.grants.has(raw) ? s.cc.scope.boards.get(raw) : undefined;
      return b ? { key: `board:${b.id}`, label: b.name } : { key: "board:other", label: "Other boards" };
    }
    case "bool": return raw === "true" ? { key: "true", label: "Yes" } : { key: "false", label: "No" };
    case "date": return { key: raw, label: raw };
    case "principal": case "team": return { key: raw };
  }
}

const NONE_LABEL: Record<GroupKind, string> = {
  stage: "No status", choice: "None", principal: "Unassigned", team: "No team", bool: "No", date: "No date", board: "Other boards",
};

async function grouped(tx: Tx, slices: Slice[], g: Operand, bucket: ChartDef["bucket"], metric: Metric, extra: (s: Slice) => SQL[] = () => []):
  Promise<Bucket[] | WidgetError> {
  const weekDay = bucket === "week" && slices.length ? weekStartDay(await readWeekStart(tx, slices[0]!.defs.workspaceId)) : 1;
  const got = await perSlice(slices, async (s) => {
    const plan = groupPlan(s, g, bucket, weekDay);
    const r = await rows<{ key: string | null; n: string; s: string | null; c: string | null }>(tx, sql`
      SELECT ${plan.key} AS key, ${metricSelect(s, metric)}
      FROM ${ident(s.defs.tableName)} r ${plan.join}
      WHERE ${where(s, extra(s))} GROUP BY 1`);
    return { plan, r };
  });
  if ("kind" in got) return got;
  const buckets = new Map<string, Bucket>();
  for (const { s, v } of got) {
    for (const row of v.r) {
      const { key, label, colour, rank } = labelOf(s, v.plan, row.key);
      const id = key ?? "\u0000none";
      const b = buckets.get(id) ?? { key, label: label ?? (key === null ? NONE_LABEL[v.plan.kind] : key), agg: { n: 0, s: 0, c: 0 }, kind: v.plan.kind, ...(colour ? { colour } : {}) };
      if (rank !== undefined) b.rank = Math.min(b.rank ?? rank, rank);
      b.agg = addAgg(b.agg, row);
      buckets.set(id, b);
    }
  }
  const people = [...buckets.values()].filter((b) => b.kind === "principal" && b.key).map((b) => b.key!);
  const teams = [...buckets.values()].filter((b) => b.kind === "team" && b.key).map((b) => b.key!);
  const names = new Map<string, string>();
  if (people.length) for (const p of await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM principal WHERE id = ANY(${uuidArray(people)})`)) names.set(p.id, p.name);
  if (teams.length) for (const t of await rows<{ id: Id; name: string }>(tx, sql`SELECT id, name FROM team WHERE id = ANY(${uuidArray(teams)})`)) names.set(t.id, t.name);
  for (const b of buckets.values()) if ((b.kind === "principal" || b.kind === "team") && b.key) b.label = names.get(b.key) ?? "Unknown";
  return [...buckets.values()];
}

const MAX_SERIES = 50;

async function chartWidget(tx: Tx, slices: Slice[], d: Stored<ChartDef>): Promise<ChartResult | WidgetError> {
  const compatible = metricSlices(slices, d);
  if ("kind" in compatible) return compatible;
  const { use, unit } = compatible;
  const b = await grouped(tx, use, d.groupBy, d.bucket, d.metric);
  if ("kind" in b) return b;
  let items: Array<{ key: string | null; label: string; agg: Agg; value: number; colour?: string; rank?: number }> =
    b.map((x) => ({ key: x.key, label: x.label, agg: x.agg, value: valueOf(d.metric, x.agg) ?? 0, ...(x.colour ? { colour: x.colour } : {}), ...(x.rank !== undefined ? { rank: x.rank } : {}) }));
  // A status or dropdown chart reads in the labels' own order, "none" last; any other grouping is ranked by
  // its figure.
  const labelled = b.some((x) => x.kind === "stage" || x.kind === "choice");
  const isDate = b.some((x) => x.kind === "date");
  // A date series' "No date" group stays out of the tail, after it.
  const noDate = isDate ? items.filter((x) => x.key === null) : [];
  if (isDate) items = items.filter((x) => x.key !== null).sort((x, y) => x.key!.localeCompare(y.key!));
  else if (labelled) items.sort((x, y) => (x.rank ?? 1e9) - (y.rank ?? 1e9) || x.label.localeCompare(y.label, "en-GB"));
  else items.sort((x, y) => y.value - x.value || x.label.localeCompare(y.label, "en-GB"));
  const cap = MAX_SERIES - noDate.length;
  if (items.length > cap) {
    // The metric over the tail's MERGED records: never a sum of averages.
    const tail = items.slice(cap - 1).reduce((a, x) => addAgg(a, { n: String(x.agg.n), s: String(x.agg.s), c: String(x.agg.c) }), { n: 0, s: 0, c: 0 });
    items = [...items.slice(0, cap - 1), { key: "rest", label: "Everything else", agg: tail, value: valueOf(d.metric, tail) ?? 0 }];
  }
  const series = [...items, ...noDate].map(({ key, label, value, colour }) => ({ key, label, value, ...(colour ? { colour } : {}) }));
  return { kind: "chart", chart: d.chart, series, ...(unit ? { unit } : {}) };
}

/** Done, or with `cancelled` closed, per status field of the slice. */
function closedStageIds(defs: ObjectTypeDef, f: FieldDef, cancelled: boolean): Id[] {
  return (defs.stages.get(f.id) ?? []).filter((st) => st.category === "done" || (cancelled && st.category === "cancelled")).map((st) => st.id);
}

/**
 * Effort is split between a record's assignees over their working days, against capacity minus absence.
 * Only people named by readable records appear.
 */
async function workloadWidget(tx: Tx, actor: Actor, slices: Slice[], d: Stored<WorkloadDef>): Promise<WorkloadResult | WidgetError> {
  const tz = slices[0]?.cc.env.timezone ?? "Europe/London";
  const weekStart = await readWeekStart(tx, actor.principal.workspaceId);
  const from = startOfWeek(todayIn(tz), weekStart);
  const to = addDays(from, d.weeks * 7 - 1);
  const got = await perSlice(slices, async (s) => {
    const person = fieldOfType(s.defs, d.personField, ["person", "people"], "a person field");
    const date = fieldOfType(s.defs, d.dateField, DATE_TYPES, "a date field");
    const effort = fieldOfType(s.defs, d.effortField, EFFORT_TYPES, "an effort field");
    const boardIds = await listable(tx, s);
    if (!boardIds.length) return [] as WorkItem[];
    const open: Condition[] = [];
    if (d.openOnly)
      for (const f of s.defs.fields) {
        if (f.type !== "status" || f.archivedAt || !f.columnName) continue;
        const closed = (s.defs.stages.get(f.id) ?? []).filter((st) => st.category === "done" || st.category === "cancelled").map((st) => st.key);
        if (closed.length) open.push({ not: { op: "in", left: { field: f.key }, right: closed } });
      }
    const filter: Condition = { all: [
      ...(s.filter ? [s.filter] : []), windowCondition(date, from, to, tz), ...open,
      { op: "is_not_empty", left: { field: person.key } }, { op: "is_not_empty", left: { field: effort.key } },
    ] };
    const { rows: recs } = await listAll(tx, actor, { boardIds, filter });
    const items: WorkItem[] = [];
    for (const r of recs) {
      const span = daySpan(date, r.values[date.key], tz);
      const hours = hoursOf(effort, r.values[effort.key]);
      const v = r.values[person.key];
      const assignees = person.type === "person" ? (typeof v === "string" ? [v] : []) : Array.isArray(v) ? (v as Id[]) : [];
      if (span && hours !== null && assignees.length) items.push({ recordId: r.id, assignees, start: span.start, end: span.end, hours });
    }
    return items;
  });
  if ("kind" in got) return got;
  const items = got.flatMap((x) => x.v);
  const people = [...new Set(items.flatMap((i) => i.assignees))];
  const spanFrom = items.reduce((m, i) => (i.start < m ? i.start : m), from);
  const spanTo = items.reduce((m, i) => (i.end > m ? i.end : m), to);
  const calendar = await loadCalendar(tx, actor, people, spanFrom, spanTo);
  const computed = computeWorkload({ people, items, from, to, period: "week", weekStart, calendar });
  const names = await namesFor(tx, new Set(people), "principal");
  const rowsOut = computed
    .map((r) => ({
      principalId: r.principalId, name: names.get(r.principalId) ?? "Unknown",
      assigned: round1(r.assigned), available: round1(r.available), over: r.over,
      count: new Set(r.cells.flatMap((c) => c.recordIds)).size,
    }))
    .filter((r) => r.count > 0)
    .sort((x, y) => y.assigned - x.assigned || x.name.localeCompare(y.name, "en-GB") || x.principalId.localeCompare(y.principalId));
  return { kind: "workload", from, to, rows: rowsOut };
}

async function progressWidget(tx: Tx, slices: Slice[], d: Stored<ProgressDef>): Promise<ProgressResult | WidgetError> {
  const got = await perSlice(slices, async (s) => {
    const f = fieldOfType(s.defs, d.statusField, ["status"], "a status field");
    const done = closedStageIds(s.defs, f, false);
    const doneExpr = done.length ? sql`count(*) FILTER (WHERE ${col(f)} = ANY(${uuidArray(done)}))` : sql`0`;
    return (await rows<{ n: string; d: string }>(tx, sql`
      SELECT count(*)::text AS n, (${doneExpr})::text AS d FROM ${ident(s.defs.tableName)} r WHERE ${where(s)}`))[0]!;
  });
  if ("kind" in got) return got;
  const total = got.reduce((a, x) => a + Number(x.v.n), 0);
  const doneN = got.reduce((a, x) => a + Number(x.v.d), 0);
  return { kind: "progress", done: doneN, total, share: total ? doneN / total : null };
}

/** A hidden board with none of the viewer's records is left out. */
async function listable(tx: Tx, s: Slice): Promise<Id[]> {
  const ok = new Set(await listableBoardIds(tx, s.cc.scope, s.defs.id));
  return s.boardIds.filter((b) => ok.has(b));
}

async function namesFor(tx: Tx, ids: Set<string>, table: "principal" | "team"): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.size) return out;
  const r = await rows<{ id: Id; name: string }>(tx, table === "principal"
    ? sql`SELECT id, name FROM principal WHERE id = ANY(${uuidArray([...ids])})`
    : sql`SELECT id, name FROM team WHERE id = ANY(${uuidArray([...ids])})`);
  for (const x of r) out.set(x.id, x.name);
  return out;
}

function dateText(v: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .format(new Date(v)).replace(",", "");
}

function toneOf(defs: ObjectTypeDef, f: FieldDef, v: unknown): string | null {
  if (f.type === "status") return defs.stages.get(f.id)?.find((s) => s.key === v)?.colour ?? null;
  if (f.type === "select") return f.options.choices?.find((c) => c.id === v)?.colour ?? null;
  return null;
}

function cellText(defs: ObjectTypeDef, f: FieldDef, v: unknown, names: Map<string, string>, tz: string): string {
  if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return "";
  const choice = (id: unknown) => f.options.choices?.find((c) => c.id === id)?.label ?? "";
  switch (f.type) {
    case "status": return defs.stages.get(f.id)?.find((s) => s.key === v)?.label ?? "";
    case "select": return choice(v);
    case "multi_select": case "tags": return (v as string[]).map(choice).filter(Boolean).join(", ");
    case "person": case "team": return names.get(v as string) ?? "";
    case "people": return (v as string[]).map((id) => names.get(id) ?? "").filter(Boolean).join(", ");
    case "checkbox": return v ? "Yes" : "No";
    case "currency": return formatMoney(v as number, f.options.currency ?? "GBP");
    case "percent": return `${v}%`;
    case "datetime": return dateText(v as string, tz);
    case "date_range": { const r = v as { start: string; end: string }; return `${r.start} – ${r.end}`; }
  }
  if (typeof v === "object") return "";
  return String(v);
}

async function tableWidget(tx: Tx, actor: Actor, slices: Slice[], d: Stored<TableDef>): Promise<TableResult | WidgetError> {
  const got = await perSlice(slices, async (s) => {
    const boardIds = await listable(tx, s);
    if (!boardIds.length) return [] as RecordRow[];
    return (await listRecords(tx, actor, { boardIds, filter: s.filter, sort: [{ operand: { attr: d.sort.attr }, dir: d.sort.dir }], limit: d.limit })).rows;
  });
  if ("kind" in got) return got;
  // The keys SQL sorts by: the title's normalised form compared byte-wise (title_norm is COLLATE "C"), then
  // the id ascending in either direction. One slice is already in SQL's order.
  const key = (r: RecordRow): Buffer | number =>
    d.sort.attr === "title" ? Buffer.from(normaliseForIndex(r.title)) : d.sort.attr === "number" ? r.number
      : (d.sort.attr === "created_at" ? r.createdAt : r.updatedAt).getTime();
  const cmp = (a: Buffer | number, b: Buffer | number) => (Buffer.isBuffer(a) ? Buffer.compare(a, b as Buffer) : (a as number) - (b as number));
  const merged = got.flatMap(({ s, v }) => v.map((r) => ({ s, r })));
  if (got.length > 1)
    merged.sort((x, y) => {
      const c = cmp(key(x.r), key(y.r));
      return (d.sort.dir === "asc" ? c : -c) || (x.r.id < y.r.id ? -1 : x.r.id > y.r.id ? 1 : 0);
    });
  const page = merged.slice(0, d.limit);
  // From the live fields of a type the viewer READS; the saved label only when they read none of the
  // source's types.
  const readable = slices.filter((s) => s.visible);
  const heading = (c: string): string => {
    for (const s of readable) { const f = liveField(s.defs, c); if (f) return f.name; }
    return d.labels?.[c] ?? c;
  };
  const ATTR_HEADINGS: Record<string, string> = { number: "ID", board: "Board", created_at: "Created", updated_at: "Updated" };
  const columns: TableResult["columns"] = d.columns.filter((c) => c !== "title" && !slices.some((s) => s.hiddenKeys.has(c))).map((c) => ({ key: c, label: ATTR_HEADINGS[c] ?? heading(c) }));
  const people = new Set<string>(), teams = new Set<string>();
  for (const { s, r } of page)
    for (const c of columns) {
      const f = liveField(s.defs, c.key);
      const v = r.values[c.key];
      if (!f || v === null || v === undefined) continue;
      if (f.type === "person") people.add(v as string);
      if (f.type === "people") for (const id of v as string[]) people.add(id);
      if (f.type === "team") teams.add(v as string);
    }
  const names = new Map([...await namesFor(tx, people, "principal"), ...await namesFor(tx, teams, "team")]);
  const scope = slices[0]?.cc.scope;
  return {
    kind: "table",
    columns,
    rows: page.map(({ s, r }) => {
      const board = scope?.grants.has(r.boardId) ? scope.boards.get(r.boardId)?.name ?? null : null;
      const cells: Record<string, string> = {};
      const tones: Record<string, string> = {};
      const faces: Record<string, string[]> = {};
      for (const c of columns) {
        if (c.key === "number") cells[c.key] = r.displayId;
        else if (c.key === "board") cells[c.key] = board ?? "";
        else if (c.key === "created_at") cells[c.key] = dateText(r.createdAt.toISOString(), s.cc.env.timezone);
        else if (c.key === "updated_at") cells[c.key] = dateText(r.updatedAt.toISOString(), s.cc.env.timezone);
        else {
          const f = liveField(s.defs, c.key);
          cells[c.key] = f && fieldType(f.type).storage !== "link" ? cellText(s.defs, f, r.values[c.key], names, s.cc.env.timezone) : "";
          const tone = f && cells[c.key] ? toneOf(s.defs, f, r.values[c.key]) : null;
          if (tone) tones[c.key] = tone;
          const v = r.values[c.key];
          const who = f?.type === "person" && typeof v === "string" ? [v] : f?.type === "people" && Array.isArray(v) ? (v as string[]) : [];
          const named = who.flatMap((id) => (names.has(id) ? [names.get(id)!] : []));
          if (named.length) faces[c.key] = named;
        }
      }
      return { id: r.id, displayId: r.displayId, title: r.title, board, cells, ...(Object.keys(tones).length ? { tones } : {}), ...(Object.keys(faces).length ? { faces } : {}) };
    }),
  };
}

function dayOf(v: unknown, f: FieldDef, tz: string): { start: string; end: string } | null {
  if (v === null || v === undefined) return null;
  if (f.type === "date_range") return v as { start: string; end: string };
  const day = f.type === "datetime" ? dateText(v as string, tz).slice(0, 10) : (v as string);
  return { start: day, end: day };
}

async function timelineWidget(tx: Tx, actor: Actor, slices: Slice[], d: Stored<TimelineDef>): Promise<TimelineResult | WidgetError> {
  const got = await perSlice(slices, async (s) => {
    const start = fieldOfType(s.defs, d.dateField, DATE_TYPES, "a date field");
    const end = d.endField ? fieldOfType(s.defs, d.endField, ["date", "datetime"], "an end date field") : undefined;
    // Starting today or later, or still running today.
    const today = (f: FieldDef) => (f.type === "datetime" ? { binding: "now" as const } : { binding: "today" as const });
    const window: Condition[] = [{ op: "gte", left: { field: start.key }, right: today(start) }];
    if (start.type === "date_range") window.push({ op: "contains", left: { field: start.key }, right: { binding: "today" } });
    if (end) window.push({ op: "gte", left: { field: end.key }, right: today(end) });
    const filter: Condition = { all: [...(s.filter ? [s.filter] : []), { any: window }] };
    const boardIds = await listable(tx, s);
    if (!boardIds.length) return { start, end, rows: [] as RecordRow[] };
    const r = await listRecords(tx, actor, { boardIds, filter, sort: [{ operand: { field: start.key }, dir: "asc" }], limit: d.limit });
    return { start, end, rows: r.rows };
  });
  if ("kind" in got) return got;
  const items: TimelineResult["items"] = [];
  for (const { s, v } of got)
    for (const r of v.rows) {
      const a = dayOf(r.values[v.start.key], v.start, s.cc.env.timezone);
      if (!a) continue;
      const b = v.end ? dayOf(r.values[v.end.key], v.end, s.cc.env.timezone) : null;
      const endDay = b && b.end > a.start ? b.end : a.end;
      items.push({ id: r.id, displayId: r.displayId, title: r.title, start: a.start, end: endDay });
    }
  items.sort((x, y) => x.start.localeCompare(y.start) || x.title.localeCompare(y.title, "en-GB") || x.id.localeCompare(y.id));
  return { kind: "timeline", items: items.slice(0, d.limit) };
}

export async function evaluateWidget(tx: Tx, actor: Actor, scope: AccessScope, kind: WidgetKind, def: StoredDefinition, cache?: ContextCache): Promise<WidgetResult> {
  if (def.stale) return BROKEN;
  const slices = await slicesOf(tx, scope, def.source, cache);
  switch (kind) {
    case "number": return numberWidget(tx, slices, def as Stored<NumberDef>);
    case "chart": return chartWidget(tx, slices, def as Stored<ChartDef>);
    case "progress": return progressWidget(tx, slices, def as Stored<ProgressDef>);
    case "table": return tableWidget(tx, actor, slices, def as Stored<TableDef>);
    case "timeline": return timelineWidget(tx, actor, slices, def as Stored<TimelineDef>);
    case "workload": return workloadWidget(tx, actor, slices, def as Stored<WorkloadDef>);
  }
}
