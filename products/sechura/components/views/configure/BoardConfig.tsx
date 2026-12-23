"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { FieldDef, FieldTypeKey, Id, RecordRow } from "@/lib/core/types";
import type { AiColumnTask } from "@/lib/ai/contract";
import type { SummaryKind } from "@/lib/core/views/types";
import type { BoardPageData } from "@/lib/ui/board-data";
import type { ViewState } from "@/lib/ui/view-state";
import { footerKinds } from "@/lib/ui/footer";
import type { tintsOf as TintsOf } from "@/lib/ui/colour-rules";
import { addColumnOps, insertColumn, labelsOf, moveColumn, typeOrderOps, type Label } from "@/lib/ui/inplace";
import { toast } from "@/packages/brand/react/Toaster";
import { ActivityColumn } from "./ActivityColumn";
import { kindLabel } from "@/lib/ui/board-builder";
import { holdsValue } from "@/lib/ui/field-kinds";
import { usePreference } from "@/components/shell/preferences";
import { prefKey } from "@/lib/core/preferences/keys";
import { groupLabel } from "@/components/views/table/TableView";
import { stageLooksOf } from "@/components/views/table/Sections";
import type { TableViewProps } from "@/components/views/table/TableView";
import { AddColumnButton, ColumnHeader, type HeaderApi } from "./ColumnHeader";

import { AddGroupRow, ConfigurableGroupHeader } from "./GroupHeader";
import { useBoardLabels } from "./LabelEditor";
import dynamic from "next/dynamic";
const AiColumnDrawer = dynamic(() => import("./AiColumnDrawer").then((m) => m.AiColumnDrawer), { ssr: false });
import { useConfigure } from "./useConfigure";
import { attrLabel, isAttrColumn } from "@/components/views/table/columns";

/**
 * An owner's or admin's edits go through useConfigure. View state a person keeps to themselves (sort, filter,
 * hidden columns, and widths when they can't save the view) goes to the URL and their own preferences.
 */

type Navigate = (state: ViewState) => void;

export interface ColumnsApi {
  defs: BoardPageData["defs"];
  kind: BoardPageData["view"]["kind"];
  columns: readonly string[];
  /** This person's view changes are saved on the view (else they're URL state until Save view). */
  savesView: boolean;
  instant: { type: boolean; board: boolean };
  canPropose: boolean;
  /** Show, hide or reorder this view's columns (`moved`: the column a reorder moved). */
  setColumns: (next: string[], summary: string, moved?: string) => Promise<void>;
  /** A view without columns (a calendar, a chart): a move is the type's own order. */
  reorderType: (next: string[], key: string) => Promise<void>;
  add: (type: string, after: string | null, extra?: { targetBoards?: string[]; target?: string; currency?: string; name?: string; inView?: boolean; rename?: boolean }) => Promise<string | null>;
  /** A copy of a column's definition, beside it in a table; its key once applied. */
  duplicate: (f: FieldDef) => Promise<string | null>;
  aiSettings: (key: string) => void;
  aiRun: (key: string) => void;
}

export function useTableConfig({ data, navigate, commitCell, collapsed, setCollapsed, rows, onDuplicateGroup, me, onColumnSettings }: {
  data: BoardPageData; navigate: Navigate; commitCell: (recordId: Id, column: string, value: unknown) => Promise<unknown>;
  collapsed: ReadonlySet<string>; setCollapsed: (s: ReadonlySet<string>) => void; rows: RecordRow[];
  onDuplicateGroup?: (key: unknown) => void;
  me: Id;
  onColumnSettings: (key: string) => void;
}): { tableConfig: Partial<TableViewProps>; overlay: ReactNode; filterSeed: { key: string; n: number } | null; labels: ReturnType<typeof useBoardLabels>; columns: string[]; columnsApi: ColumnsApi } {
  const { board, defs, view, state } = data;
  const { change, instant, canPropose } = useConfigure();
  const labels = useBoardLabels(defs);
  // Relative-date rules ("due before today") move on at midnight without an edit.
  const [today, setToday] = useState(() => localToday());
  // The evaluator loads only on a view that has colour rules (first paint of the others doesn't carry it).
  const ruled = !!view.definition.colouring?.length;
  const [evaluate, setEvaluate] = useState<typeof TintsOf | null>(null);
  useEffect(() => {
    if (ruled && !evaluate) void import("@/lib/ui/colour-rules").then((m) => setEvaluate(() => m.tintsOf));
  }, [ruled, evaluate]);
  useEffect(() => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    const t = setTimeout(() => setToday(localToday()), next.getTime() - now.getTime());
    return () => clearTimeout(t);
  }, [today]);
  // A moved column shows in its new place at once (optimistic) until the view re-reads.
  const [moved, setMoved] = useState<string[] | null>(null);
  useEffect(() => { setMoved(null); }, [data]);
  const columns = useMemo(() => {
    const c = moved ?? state.columns ?? view.definition.columns;
    return c.includes("title") ? c : ["title", ...c];
  }, [moved, state.columns, view.definition.columns]);
  const savesView = instant.board && !view.personal;
  const viewFor = useCallback((patch: Record<string, unknown>) => (view.personal ? undefined : { key: view.key, patch }), [view.personal, view.key]);

  // The view's widths are for everyone; someone who can't save the view keeps their own, on the server.
  const widthsKey = prefKey("widths", board.key, view.key);
  const [stored, setMine] = usePreference<Record<string, number>>(savesView ? null : widthsKey, data.prefs[widthsKey] as Record<string, number> | undefined,
    { fallback: {}, legacy: `sechura:${widthsKey}`, parse: (raw) => (raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, number> : null), empty: (v) => !Object.keys(v).length, debounceMs: 250 });
  const mine = useMemo(() => (savesView ? {} : stored), [savesView, stored]);
  const saved = useMemo(() => view.definition.widths ?? {}, [view.definition.widths]);
  /** Widths set here that the saved view doesn't have yet: a second column resized before the first was read back took it away. */
  const [asked, setAsked] = useState<Readonly<Record<string, number | null>>>({});
  const settle = (done: (key: string, w: number | null) => boolean) => setAsked((a) => {
    const left = Object.entries(a).filter(([k, w]) => !done(k, w));
    return left.length === Object.keys(a).length ? a : Object.fromEntries(left);
  });
  useEffect(() => { settle((k, w) => (saved[k] ?? null) === w); }, [saved]);
  const wanted = useMemo(() => Object.fromEntries(Object.entries({ ...saved, ...asked }).filter((e): e is [string, number] => e[1] !== null)), [saved, asked]);
  const widths = useMemo(() => ({ ...wanted, ...mine }), [wanted, mine]);
  const label = (key: string) => defs.fields.find((f) => f.key === key)?.name ?? attrLabel(defs, key);

  const onResize = useCallback((key: string, width: number | null, done: boolean) => {
    if (!done) return;
    if (savesView) {
      const next = { ...wanted };
      if (width === null) delete next[key]; else next[key] = width;
      setAsked((a) => ({ ...a, [key]: width }));
      void change([], { summary: `Resized ${label(key)}`, silent: true, view: viewFor({ widths: next }) })
        .then((o) => { if (o.status !== "applied") settle((k, w) => k === key && w === width); });
    } else {
      const next = { ...mine };
      if (width === null) delete next[key]; else next[key] = width;
      setMine(next);
    }
  }, [savesView, wanted, mine, change, viewFor, setMine]); // eslint-disable-line react-hooks/exhaustive-deps

  const onReorder = useCallback((key: string, before: string | null) => {
    const idx = before ? columns.filter((k) => k !== key).indexOf(before) : columns.length;
    const next = moveColumn(columns, key, idx < 0 ? columns.length : idx);
    setMoved(next);
    if (savesView) void change([], { summary: `Moved ${label(key)}`, silent: true, view: viewFor({ columns: next }) }).then((o) => { if (o.status !== "applied") setMoved(null); });
    else navigate({ ...state, columns: next });
  }, [columns, savesView, change, viewFor, navigate, state]); // eslint-disable-line react-hooks/exhaustive-deps

  const [renaming, setRenaming] = useState<string | null>(null);
  const [filterSeed, setFilterSeed] = useState<{ key: string; n: number } | null>(null);
  const grouped = !!state.groupBy && view.kind === "table";
  const footer = useMemo(() => footerKinds(defs, columns, state.groupBy ?? { attr: "board" }, view.definition.summaries ?? {}), [defs, columns, state.groupBy, view.definition.summaries]);

  const [aiDrawer, setAiDrawer] = useState<null | { kind: "create"; task: AiColumnTask; after: string | null } | { kind: "edit"; key: string; step: "setup" | "run" }>(null);
  const [activity, setActivity] = useState<{ type: "progress" | "changed_by"; after: string | null; name: string } | null>(null);
  const onAdd = useCallback(async (type: string, after: string | null, extra: { targetBoards?: string[]; target?: string; currency?: string; name?: string; inView?: boolean; rename?: boolean } = {}) => {
    if (type.startsWith("ai:")) { setAiDrawer({ kind: "create", task: type.slice(3) as AiColumnTask, after }); return null; }
    const name = extra.name?.trim() || kindLabel(type);
    if (type === "changed_by" || type === "progress") {
      setActivity({ type, name, after });
      return null;
    }
    const { key, ops } = addColumnOps(defs, { name, type, target: extra.target, targetBoards: extra.targetBoards, currency: extra.currency });
    const out = await change(ops, { summary: holdsValue({ type: type as FieldTypeKey }) ? `Added column ${name}` : `Added ${name} to each record's card`, toastId: `column:${key}`,
      ...(extra.inView === false ? {} : { view: viewFor({ columns: insertColumn(columns, key, after ?? columns[columns.length - 1]) }) }) });
    if (out.status === "applied" && extra.rename !== false) setRenaming(key);
    return out.status === "applied" ? key : null;
  }, [defs, change, viewFor, columns]);

  const api: HeaderApi = {
    defs, columns, footer, grouped,
    onSort: (key, dir) => {
      const attr = key !== "client_account" && isAttrColumn(defs, key);
      const operand = attr ? { attr: key as "number" } : { field: key };
      navigate({ ...state, sort: [{ operand, dir }, ...state.sort.filter((x) => JSON.stringify(x.operand) !== JSON.stringify(operand))] });
    },
    onGroup: (key) => navigate({ ...state, groupBy: { field: key } }),
    onHide: (key) => navigate({ ...state, columns: columns.filter((k) => k !== key) }),
    onFilterBy: (key) => setFilterSeed({ key, n: Date.now() }),
    onMove: onReorder,
    onFooter: (key, kind: SummaryKind) => void change([], { summary: `Group footer of ${label(key)} shows ${kind === "none" ? "nothing" : kind}`, view: viewFor({ summaries: { ...(view.definition.summaries ?? {}), [key]: kind } }) }),
    onAdd, viewFor, renaming, setRenaming, version: data,
    onSettings: (key) => (defs.fields.find((f) => f.key === key)?.type === "ai" ? setAiDrawer({ kind: "edit", key, step: "setup" }) : onColumnSettings(key)),
    onAiRun: (key) => setAiDrawer({ kind: "edit", key, step: "run" }),
  };

  const groupField = state.groupBy && "field" in state.groupBy ? defs.fields.find((f) => f.key === (state.groupBy as { field: string }).field) ?? null : null;
  const targets = useMemo(() => (data.table?.sections ?? []).map((s) => ({ key: s.key, ...groupLabel(s.key, state.groupBy!, defs, data.people, data.teams) })), [data.table?.sections, state.groupBy, defs, data.people, data.teams]);
  const sectionKeys = (data.table?.sections ?? []).map((s) => JSON.stringify(s.key ?? null));
  const setAll = (shut: boolean) => setCollapsed(new Set(shut ? sectionKeys : []));
  const looks = useMemo(() => stageLooksOf(defs, defs.fields.find((f) => f.type === "status" && f.key !== groupField?.key) ?? null), [defs, groupField]);

  const tableConfig: Partial<TableViewProps> = view.kind !== "table" ? {} : {
    widths, onResize, onReorder,
    renderHeader: (col) => <ColumnHeader col={col} api={api} />,
    headerTail: canPropose ? <AddColumnButton onAdd={(t) => void onAdd(t, null)} /> : undefined,
    footerKinds: footer,
    renderGroupHeader: grouped ? (g) => (
      <ConfigurableGroupHeader g={g} field={groupField} defs={defs} noun={defs.name.toLowerCase()} looks={looks}
        onCollapseAll={() => setAll(true)} onExpandAll={() => setAll(false)}
        onDuplicate={onDuplicateGroup && groupField?.type === "select" && g.key !== null && g.key !== undefined && data.canEdit ? () => onDuplicateGroup(g.key) : undefined} />
    ) : undefined,
    groupTargets: targets,
    groupTail: grouped && groupField && (groupField.type === "select" || groupField.type === "status") && canPropose ? <AddGroupRow field={groupField} defs={defs} /> : undefined,
    onMoveToGroup: grouped && data.canEdit && groupField ? async (recordId, key) => {
      const r = rows.find((x) => x.id === recordId);
      if (!r || JSON.stringify(r.values[groupField.key] ?? null) === JSON.stringify(key ?? null)) return;
      // The table moves the row at once and slides it back when this answers false.
      return (await commitCell(recordId, groupField.key, key)) !== false;
    } : undefined,
    // Grouped by a dropdown or a status, the groups are its labels, so dragging a group's header reorders the
    // labels.
    onReorderGroup: grouped && groupField && (groupField.type === "select" || groupField.type === "status") && canPropose ? async (key, before) => {
      const all = labelsOf(defs, groupField);
      const idOf = (l: Label) => (groupField.type === "status" ? l.key : l.id);
      const at = all.findIndex((l) => idOf(l) === key);
      if (at < 0) return false;
      const next = all.filter((_, i) => i !== at);
      const to = before === null || before === undefined ? next.length : next.findIndex((l) => idOf(l) === before);
      next.splice(to < 0 ? next.length : to, 0, all[at]!);
      const out = await labels.save(groupField, all, next);
      if (out.status === "error") toast(out.error ?? "That didn't go through.", { tone: "danger", duration: 9_000 });
      return out.status === "applied";
    } : undefined,
    sorted: state.sort.length > 0,
    tints: ruled && evaluate ? (r: RecordRow) => evaluate(defs, view.definition.colouring!, r, { me, today, now: new Date() }) : undefined,
  };
  // Show, hide and reorder are saved on the view for whoever may save it, else they are this person's URL state.
  // A move also reorders the type's own fields when this person's edits to the type apply at once.
  const columnsApi: ColumnsApi = {
    defs, kind: view.kind, columns, savesView, instant, canPropose,
    setColumns: async (next, summary, moved) => {
      setMoved(next);
      if (!savesView) { navigate({ ...state, columns: next }); return; }
      const order = moved && instant.type ? typeOrderOps(defs, next, moved) : [];
      const out = await change(order, { summary, silent: true, view: viewFor({ columns: next }) });
      if (out.status !== "applied") setMoved(null);
    },
    reorderType: async (next, key) => {
      const ops = typeOrderOps(defs, next, key);
      if (ops.length) await change(ops, { summary: `Moved ${label(key)}`, silent: true });
    },
    add: onAdd,
    duplicate: async (f) => {
      const { duplicateColumnOps } = await import("@/lib/ui/inplace");
      const d = duplicateColumnOps(defs, f);
      const out = await change(d.ops, { summary: `Duplicated ${f.name}`, ...(view.kind === "table" ? { view: viewFor({ columns: insertColumn(columns, d.key, f.key) }) } : {}) });
      return out.status === "applied" ? d.key : null;
    },
    aiSettings: (key) => setAiDrawer({ kind: "edit", key, step: "setup" }),
    aiRun: (key) => setAiDrawer({ kind: "edit", key, step: "run" }),
  };
  void collapsed;
  const aiField = aiDrawer?.kind === "edit" ? defs.fields.find((f) => f.key === aiDrawer.key) ?? null : null;
  return {
    tableConfig, filterSeed, labels, columns, columnsApi,
    overlay: <>
      {activity && <ActivityColumn {...activity} board={board.key} defs={defs}
        viewFor={(key) => view.kind !== "table" ? undefined : viewFor({ columns: insertColumn(columns, key, activity.after ?? columns[columns.length - 1]) })}
        onClose={() => setActivity(null)} />}
      {aiDrawer && (aiDrawer.kind === "create" || aiField) && (
        <AiColumnDrawer defs={defs} board={board.key}
          mode={aiDrawer.kind === "create" ? aiDrawer : { kind: "edit", field: aiField!, step: aiDrawer.step }}
          addToView={(key) => viewFor({ columns: insertColumn(columns, key, (aiDrawer.kind === "create" ? aiDrawer.after : null) ?? columns[columns.length - 1]) })}
          onClose={() => setAiDrawer(null)} />
      )}
    </>,
  };
}

/** Today in the browser's zone (relative-date colour rules read it). */
function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
