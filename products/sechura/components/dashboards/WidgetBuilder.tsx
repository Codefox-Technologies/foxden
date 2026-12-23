"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { Button, Input } from "@/packages/brand/react/controls";
import { Select } from "@/components/ui/Select";
import { toast } from "@/packages/brand/react/toast-store";
import type { FieldTypeKey, ObjectTypeDef } from "@/lib/core/types";
import type { Condition } from "@/lib/core/query/ast";
import { defaultWidth, type Widget, type WidgetKind, type WidgetWidth } from "@/lib/dashboards/types";
import type { BuilderCatalog, CatalogField } from "@/lib/ui/dashboards";
import type { Person } from "@/lib/ui/directory";
import { addWidgetAction, editWidgetAction, widgetFilterContextAction } from "@/app/(work)/dashboards/actions";
import { Segmented } from "@/packages/brand/react/Filter";
import { FilterBuilder } from "@/components/views/configure/Toolbar";
import { ChartColumn, ChartGantt, Gauge, Hash, Table2, Users, type LucideIcon } from "lucide-react";

export const KIND_ICONS: Record<WidgetKind, LucideIcon> = { number: Hash, chart: ChartColumn, progress: Gauge, table: Table2, timeline: ChartGantt, workload: Users };
const KINDS: Array<{ kind: WidgetKind; label: string; hint: string }> = [
  { kind: "number", label: "Number", hint: "A count, sum or average" }, { kind: "chart", label: "Chart", hint: "Columns, a line or a status battery" },
  { kind: "progress", label: "Progress", hint: "How much is done" }, { kind: "table", label: "Table", hint: "The latest records" },
  { kind: "timeline", label: "Timeline", hint: "Records on their dates" }, { kind: "workload", label: "Workload", hint: "Hours against capacity" },
];
const NUMERIC: FieldTypeKey[] = ["number", "currency", "percent", "duration", "rating"];
const GROUPABLE: FieldTypeKey[] = ["status", "select", "multi_select", "tags", "person", "people", "team", "checkbox", "date", "datetime"];
const COLUMNS_NOT: FieldTypeKey[] = ["link", "dependency", "file", "signature", "location", "long_text"];

function sharedFields(catalog: BuilderCatalog, boardIds: readonly string[]): CatalogField[] {
  const types = [...new Set(boardIds.map((id) => catalog.boards.find((b) => b.id === id)?.typeId).filter(Boolean) as string[])];
  if (!types.length) return [];
  const [first, ...rest] = types.map((t) => catalog.fields[t] ?? []);
  return first!.filter((f) => rest.every((fs) => fs.some((g) => g.key === f.key && g.type === f.type && g.numeric === f.numeric)));
}

/** What a kind can't be drawn without: a shared field of each of these. */
const DATES: FieldTypeKey[] = ["date", "datetime", "date_range"], PEOPLE: FieldTypeKey[] = ["person", "people"], EFFORT: FieldTypeKey[] = ["number", "duration"];
const NEEDS: Partial<Record<WidgetKind, { fields: FieldTypeKey[][]; words: string }>> = {
  progress: { fields: [["status"]], words: "a status field" },
  timeline: { fields: [DATES], words: "a date field" },
  workload: { fields: [PEOPLE, DATES, EFFORT], words: "a person, a date and an effort field" },
};
function fitting(catalog: BuilderCatalog, kind: WidgetKind, ids: readonly string[]): string[] {
  const needs = NEEDS[kind]?.fields ?? [];
  return ids.reduce<string[]>((kept, id) => {
    const fields = sharedFields(catalog, [...kept, id]);
    return needs.every((types) => fields.some((f) => types.includes(f.type))) ? [...kept, id] : kept;
  }, []);
}

type TableSort = { attr: "updated_at" | "created_at" | "title" | "number"; dir: "asc" | "desc" };
const SORTS: Array<[TableSort["attr"], string]> = [["updated_at", "Last updated"], ["created_at", "Created"], ["title", "Title"], ["number", "ID"]];
const LIMITS = [5, 10, 20, 50];

/** Offers only fields every chosen board's type has; the server checks again. Editing keeps the widget's kind. */
export function WidgetBuilder({ dashboardId, catalog, onAdded, boards = [], initial }: {
  dashboardId: string; catalog: BuilderCatalog;
  onAdded?: (widgetId: string) => void;
  boards?: string[];
  initial?: Widget;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const def = (initial?.definition ?? {}) as Record<string, unknown> & { source?: { boardIds: string[]; filter: Condition | null } };
  const at = <T,>(k: string, fallback: T): T => (def[k] === undefined || def[k] === null ? fallback : def[k] as T);
  const metric0 = at<{ agg: "count" | "sum" | "avg"; field?: string }>("metric", { agg: "count" });
  const group0 = at<{ attr?: string; field?: string } | null>("groupBy", null);
  const [kind, setKind] = useState<WidgetKind>(initial?.kind ?? "number");
  const [title, setTitle] = useState(initial?.title ?? "Number");
  const [boardIds, setBoardIds] = useState<string[]>(() => (def.source?.boardIds ?? boards).filter((id) => catalog.boards.some((b) => b.id === id)));
  const [chosen, setChosen] = useState(boardIds);
  const [agg, setAgg] = useState<"count" | "sum" | "avg">(metric0.agg);
  const [field, setField] = useState(metric0.field ?? "");
  const [groupBy, setGroupBy] = useState(group0 ? (group0.attr ? `@${group0.attr}` : group0.field!) : "status");
  const [chart, setChart] = useState<"bar" | "line" | "pie">(at("chart", "bar"));
  const [bucket, setBucket] = useState<"day" | "week" | "month">(at("bucket", "month"));
  const [dateField, setDateField] = useState(at("dateField", ""));
  const [columns, setColumns] = useState<string[]>(at("columns", ["number", "board"]));
  const [personField, setPersonField] = useState(at("personField", ""));
  const [effortField, setEffortField] = useState(at("effortField", ""));
  const [weeks, setWeeks] = useState(at("weeks", 4));
  const [openOnly, setOpenOnly] = useState(at("openOnly", true));
  const [filter, setFilter] = useState<Condition | null>(def.source?.filter ?? null);
  const [statusField, setStatusField] = useState(at("statusField", ""));
  const [sort, setSort] = useState<TableSort>(at("sort", { attr: "updated_at", dir: "desc" }));
  const [limit, setLimit] = useState<number>(at("limit", kind === "timeline" ? 50 : 20));
  const [width, setWidth] = useState<WidgetWidth>(initial?.width ?? defaultWidth(initial?.kind ?? "number"));
  const [widthTouched, setWidthTouched] = useState(!!initial);

  const common = useMemo(() => sharedFields(catalog, boardIds), [boardIds, catalog]);
  const columnOpts = useMemo(() => {
    const [first = [], ...rest] = boardIds.map((id) => catalog.fields[catalog.boards.find((b) => b.id === id)?.typeId ?? ""] ?? []);
    return [["number", "ID"], ["board", "Board"], ["created_at", "Created"], ["updated_at", "Updated"],
      ...first.filter((f) => !COLUMNS_NOT.includes(f.type) && rest.every((fs) => fs.some((g) => g.key === f.key))).map((f) => [f.key, f.name])] as Array<[string, string]>;
  }, [boardIds, catalog]);
  const of = (types: FieldTypeKey[]) => common.filter((f) => types.includes(f.type));

  // A field question starts on the boards' first fitting field, and the button says why it waits until the
  // widget can be made.
  const opts = (types: FieldTypeKey[], name: (f: CatalogField) => string = (f) => f.name) => of(types).map((f) => [f.key, name(f)] as [string, string]);
  const pick = (value: string, options: Array<[string, string]>) => (options.some(([id]) => id === value) ? value : options[0]?.[0] ?? "");
  const numberOpts = common.filter((f) => NUMERIC.includes(f.type) || f.numeric).map((f) => [f.key, f.name] as [string, string]);
  const dateOpts = opts(DATES), personOpts = opts(PEOPLE);
  const effortOpts = opts(EFFORT, (f) => (f.type === "duration" ? `${f.name} (duration)` : `${f.name} (hours)`));
  const groupOpts: Array<[string, string]> = [["@board", "Board"], ["@created_by", "Created by"], ["@created_at", "Created date"], ["@updated_at", "Updated date"], ...opts(GROUPABLE)];
  const fieldV = pick(field, numberOpts), dateV = pick(dateField, dateOpts), personV = pick(personField, personOpts), effortV = pick(effortField, effortOpts);
  const statusOpts = opts(["status"]), statusV = pick(statusField, statusOpts);
  const groupV = pick(groupBy, groupOpts);
  const byDate = groupV === "@created_at" || groupV === "@updated_at" || common.some((f) => f.key === groupV && (f.type === "date" || f.type === "datetime"));
  const why = !catalog.boards.length ? "There are no boards you can read yet. A widget needs one to count."
    : !boardIds.length ? (NEEDS[kind] ? `Tick a board with ${NEEDS[kind]!.words}.` : "Tick at least one board.")
    : !title.trim() ? "Give the widget a title."
    : initial && agg !== "count" && field && field !== fieldV ? "The saved metric is unavailable. Choose a field before saving."
    : (kind === "number" || kind === "chart") && agg !== "count" && !fieldV ? "These boards share no number field to add up."
    : kind === "progress" && !of(["status"]).length ? "These boards share no status field."
    : kind === "timeline" && !dateV ? "These boards share no date field."
    : kind === "workload" && !(personV && dateV && effortV) ? "Workload needs a person, a date and an effort field on these boards."
    : null;

  const metric = agg === "count" ? { agg } : { agg, field: fieldV };
  const definition = (): Record<string, unknown> => {
    const source = { boardIds, filter };
    const group = groupV.startsWith("@") ? { attr: groupV.slice(1) } : { field: groupV };
    const shape = ((): Record<string, unknown> => {
      switch (kind) {
        case "number": return { source, metric };
        case "chart": return { source, chart, groupBy: group, bucket, metric };
        case "progress": return { source, statusField: statusV };
        // Only the columns on offer: one whose field went, or that a newly ticked board lacks, has no tick left to clear.
        case "table": return { source, columns: columns.filter((c) => columnOpts.some(([k]) => k === c)), sort, limit };
        case "timeline": return { source, dateField: dateV, ...(typeof def.endField === "string" ? { endField: def.endField } : {}), limit: Math.min(limit, 200) };
        case "workload": return { source, personField: personV, dateField: dateV, effortField: effortV, weeks, openOnly };
      }
    })();
    // A width left at its kind's own isn't stored, so the widget follows the kind's default.
    return width === defaultWidth(kind) && !initial?.definition?.width ? shape : { ...shape, width };
  };

  const select = (label: string, value: string, set: (v: string) => void, options: Array<[string, string]>) => (
    <div className="db-field">
      <span className="fx-label" aria-hidden>{label}</span>
      <Select label={label} value={value} onChange={set} options={options.map(([id, l]) => ({ id, label: l }))} />
    </div>
  );
  const metricControls = (sumOnly = false) => (
    <>
      {select("Measure", agg, (v) => setAgg(v as typeof agg), sumOnly ? [["count", "Count records"], ["sum", "Sum of a field"]] : [["count", "Count records"], ["sum", "Sum of a field"], ["avg", "Average of a field"]])}
      {agg !== "count" && select("Field", fieldV, setField, numberOpts)}
    </>
  );

  return (
    <form
      className="db-builder"
      onSubmit={(e) => {
        e.preventDefault();
        if (why) return;
        start(async () => {
          const r = initial
            ? await attempt(editWidgetAction({ dashboardId, widgetId: initial.id, title, definition: definition() }))
            : await attempt(addWidgetAction({ dashboardId, kind, title, definition: definition() }));
          if (r.error) { toast(r.error, { tone: "danger" }); return; }
          if (!initial) setTitle(KINDS.find((k) => k.kind === kind)!.label);
          else toast(`Saved ${title.trim()}.`, { tone: "success" });
          router.refresh();
          onAdded?.(r.data!.id);
        });
      }}
    >
      <div className="db-kinds" role="radiogroup" aria-label="Kind">
        {KINDS.filter((k) => !initial || k.kind === kind).map((k) => {
          const Icon = KIND_ICONS[k.kind];
          return (
            <label key={k.kind} className="db-kind" data-kind={k.kind}>
              <input type="radio" name="db-kind" value={k.kind} checked={kind === k.kind} disabled={!!initial && k.kind !== kind}
                onChange={() => {
                  setKind(k.kind);
                  setBoardIds(fitting(catalog, k.kind, chosen));
                  if (!title.trim() || KINDS.some((x) => x.label === title)) setTitle(k.label);
                  if (!widthTouched) setWidth(defaultWidth(k.kind));
                  if (k.kind === "timeline" && limit === 20) setLimit(50); else if (k.kind === "table" && limit === 50) setLimit(20);
                }} />
              <span className="db-kind-icon" aria-hidden><Icon size={20} strokeWidth={1.75} /></span>
              <span className="db-kind-name">{k.label}</span>
              <span className="db-kind-hint">{k.hint}</span>
            </label>
          );
        })}
      </div>
      <label className="db-field"><span className="fx-label">Title</span><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required /></label>
      <fieldset className="db-boards">
        <legend className="fx-label">Boards</legend>
        {catalog.boards.map((b) => (
          <label key={b.id} className="db-check" title={`${b.name} (${b.typeName})`}>
            <input type="checkbox" checked={boardIds.includes(b.id)}
              onChange={(e) => { const next = e.target.checked ? [...boardIds, b.id] : boardIds.filter((x) => x !== b.id); setBoardIds(next); setChosen(next); }} />
            <span className="db-check-text">{b.name} <span className="wl-muted">({b.typeName})</span></span>
          </label>
        ))}
      </fieldset>
      <div className="db-builder-row">
        {kind === "number" && metricControls()}
        {kind === "chart" && (
          <>
            {select("Chart", chart, (v) => setChart(v as typeof chart), [["bar", "Bars"], ["line", "Line (dates)"], ["pie", "Status battery"]])}
            {select("Group by", groupV, setGroupBy, groupOpts)}
            {byDate && select("Dates by", bucket, (v) => setBucket(v as typeof bucket), [["day", "Day"], ["week", "Week"], ["month", "Month"]])}
            {metricControls()}
          </>
        )}
        {kind === "progress" && (statusOpts.length > 1
          ? select("Status", statusV, setStatusField, statusOpts)
          : <p className="wl-muted">Share of records in a done stage of {statusOpts[0]?.[1] ?? "the status field"}.</p>)}
        {kind === "table" && (
          <fieldset className="db-boards">
            <legend className="fx-label">Columns</legend>
            {columnOpts.map(([k, l]) => (
              <label key={k} className="db-check" title={l}>
                <input type="checkbox" checked={columns.includes(k)}
                  onChange={(e) => setColumns((cs) => (e.target.checked ? [...cs, k] : cs.filter((x) => x !== k)))} />
                <span className="db-check-text">{l}</span>
              </label>
            ))}
          </fieldset>
        )}
        {kind === "table" && (
          <>
            {select("Sort by", sort.attr, (v) => setSort((x) => ({ attr: v as TableSort["attr"], dir: v === x.attr ? x.dir : v === "title" ? "asc" : "desc" })), SORTS)}
            {select("Order", sort.dir, (v) => setSort((x) => ({ ...x, dir: v as TableSort["dir"] })), sort.attr === "title" ? [["asc", "A to Z"], ["desc", "Z to A"]] : [["desc", "Newest first"], ["asc", "Oldest first"]])}
            {select("Rows", String(limit), (v) => setLimit(Number(v) || 20), LIMITS.map((n) => [String(n), `${n} rows`] as [string, string]))}
          </>
        )}
        {kind === "timeline" && select("Date", dateV, setDateField, dateOpts)}
        {kind === "workload" && (
          <>
            {select("Person", personV, setPersonField, personOpts)}
            {select("When", dateV, setDateField, dateOpts)}
            {select("Effort", effortV, setEffortField, effortOpts)}
            {select("Weeks", String(weeks), (v) => setWeeks(Number(v) || 4), [["1", "This week"], ["2", "2 weeks"], ["4", "4 weeks"], ["8", "8 weeks"], ["12", "12 weeks"]])}
            <label className="db-check"><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Open records only</label>
          </>
        )}
      </div>
      <WidgetFilter boardIds={boardIds} catalog={catalog} filter={filter} onFilter={setFilter} />
      <div className="db-field">
        <span className="fx-label" aria-hidden>Width</span>
        <Segmented size="sm" label="Width" value={width} options={[{ value: "narrow", label: "One column" }, { value: "wide", label: "Two columns" }, { value: "full", label: "Full width" }]}
          onValueChange={(v) => { setWidth(v as WidgetWidth); setWidthTouched(true); }} />
      </div>
      <div className="db-builder-foot">
        {why && <span className="db-builder-why" role="status">{why}</span>}
        <Button type="submit" variant="primary" disabled={pending || !!why}>{initial ? "Save widget" : "Add to dashboard"}</Button>
      </div>
    </form>
  );
}

/**
 * Built over the first chosen board's fields, as the reader sees them; the server checks the rules against
 * every chosen board.
 */
function WidgetFilter({ boardIds, catalog, filter, onFilter }: { boardIds: string[]; catalog: BuilderCatalog; filter: Condition | null; onFilter: (c: Condition | null) => void }) {
  const first = boardIds[0];
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [ctx, setCtx] = useState<{ defs: ObjectTypeDef; people: Person[]; board: string } | null>(null);
  useEffect(() => {
    if (!first) return void setCtx(null);
    let live = true;
    void attempt(widgetFilterContextAction({ boardId: first })).then((r) => {
      if (!live) return;
      setFailed(r.ok ? null : r.error ?? "");
      if (r.ok && r.data) setCtx(r.data);
    });
    return () => { live = false; };
  }, [first, tries]);
  const types = new Set(boardIds.map((id) => catalog.boards.find((b) => b.id === id)?.typeId));
  return (
    <div className="db-field db-filter">
      <span className="fx-label" aria-hidden>Only records where</span>
      <div className="db-filter-row">
        {ctx ? <FilterBuilder board={ctx.board} defs={ctx.defs} people={ctx.people} filter={filter} onFilter={onFilter} />
          : first && failed !== null ? <LoadFailed what="The board's fields" why={failed} onRetry={() => setTries((n) => n + 1)} />
          : <span className="wl-muted">{first ? "Loading…" : "Tick a board to filter its records."}</span>}
        {filter && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => onFilter(null)}>Clear</button>}
      </div>
      {types.size > 1 && <span className="db-builder-why">Rules use {catalog.boards.find((b) => b.id === first)?.typeName ?? "the first board"}&apos;s fields; every board must have them.</span>}
    </div>
  );
}
