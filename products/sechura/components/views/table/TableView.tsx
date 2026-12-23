"use client";

import { CardField, CARD_ACTS } from "../kanban/CardField";
import { rolesOf } from "@/lib/core/roles";

import { CellActivity, ChangedField, type EditConflict } from "@/components/live/Presence";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import type { DragLocationHistory, Input } from "@atlaskit/pragmatic-drag-and-drop/types";
import { useSettle } from "@/components/dnd/settle";
import { landingIndex, moved as movedOrder, type Box } from "@/lib/ui/sortable";
import { ArrowDown, ArrowDownToLine, ArrowDownWideNarrow, ArrowUp, ArrowUpNarrowWide, ArrowUpToLine, ChevronDown, ChevronRight, CornerDownRight, EyeOff, GripVertical, ListRestart, Rows3 } from "lucide-react";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { Operand } from "@/lib/core/query/ast";
import type { Person, TeamRef } from "@/lib/ui/directory";
import type { Section } from "@/lib/ui/sections";
import type { Children } from "@/lib/ui/subitems";
import type { UiState } from "@/lib/ui/run";
import { GROUPABLE, SORTABLE } from "@/lib/ui/filter-facets";
import { cellAfterKey as nextCell, type GridCell as Pos } from "@/packages/brand/react/grid-state";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { FieldValue } from "@/components/fields/FieldValue";
import { FieldEditor, FloatingEditor, floats } from "@/components/fields/FieldEditor";
import { isInlineEditable } from "@/components/fields/format";
import { LinkPicker, type LinkApi } from "@/components/fields/LinkPicker";
import { isLinkField } from "@/lib/ui/field-kinds";
import { ICON_SM } from "@/components/ui/icons";
import { PartBoundary } from "@/components/ui/LoadFailed";
import { LazyMenu } from "@/components/views/configure/Lazy";
import type { SummaryKind } from "@/lib/core/views/types";
import { defaultWidth } from "@/lib/ui/inplace";
import { cellValue, resolveColumns, type Column } from "./columns";
import { AddRow, GroupHeader, SummaryCells, stageLooksOf } from "./Sections";
import { AutoLoad } from "../AutoLoad";
import { HBAR_H, HScrollBar } from "../HScrollBar";
import type { Tints } from "@/lib/ui/colour-rules";
import type { RowSelection, Tri } from "./selection";
import type { Place } from "@/lib/core/records/rank";
import { useLive } from "@/lib/ui/live";
import { holds, placeAt, placeIn, stepPlace } from "@/lib/ui/manual-order";
import { toast } from "@/packages/brand/react/Toaster";
import { defaultPlural } from "@/lib/core/roles";
import { subColumnsOf, subItemColumn, type SubColumns } from "./sub-columns";

/**
 * Filtering, sorting and grouping are server-side, so no TanStack table feature is registered. An ARIA grid:
 * the grid element keeps focus and points at the active cell with `aria-activedescendant`.
 */
export interface TableViewProps {
  defs: ObjectTypeDef;
  columns: readonly string[];
  /** Keys on the sub-items' own type; absent: the columns they share. */
  subColumns?: readonly string[];
  /** The rows (ungrouped), or every section's loaded rows in order (grouped). */
  rows: RecordRow[];
  /** What an empty board says, under its "+ Add" row (on a phone, in place of the cards). */
  empty?: ReactNode;
  /** All matching records (for aria-rowcount), when known. */
  total?: number;
  groupBy: Operand | null;
  groups: Array<{ key: unknown; count: number }> | null;
  /** Without them a grouped table falls back to headers in one stream. */
  sections?: Section[] | null;
  people: readonly Person[];
  teams: readonly TeamRef[];
  accounts?: ReadonlyArray<{ id: Id; name: string }>;
  hasMore: boolean;
  onLoadMore: () => void;
  /**
   * May answer whether the save went through; false marks the cell "not saved" with a retry that keeps the
   * chosen value.
   */
  onCommit: (recordId: Id, column: string, value: unknown) => void | Promise<boolean | void>;
  onOpen: (recordId: Id) => void;
  canEdit: boolean;
  initialRect?: { width: number; height: number };
  /** The record noun ("job"), for "Add job" and counts. */
  noun?: string;
  nouns?: string;
  /** Collapsed sections, by JSON key; and the toggle. */
  collapsed?: ReadonlySet<string>;
  onToggleSection?: (key: string) => void;
  onSectionMore?: (key: unknown) => void;
  /** Add a record in a section (its group value preset); resolves true when added. */
  onAddInSection?: (key: unknown, title: string) => Promise<boolean>;
  /** Readable sub-items per row; the loader for a row's sub-items; adding one. */
  childCounts?: Readonly<Record<Id, number>>;
  loadChildren?: (recordId: Id) => Promise<UiState<Children>>;
  onAddChild?: (parent: RecordRow, title: string) => Promise<RecordRow | null>;
  /** Column header menu: sort, group by, hide. */
  onColumnAction?: (key: string, action: "asc" | "desc" | "group" | "hide") => void;
  /**
   * Widths in px by column key, else each kind's default. `onResize` runs while a header's edge is dragged
   * (done=false) and when it's let go (done=true; width null = back to the default). `onReorder`: before another
   * column (null: last).
   */
  widths?: Readonly<Record<string, number>>;
  onResize?: (key: string, width: number | null, done: boolean) => void;
  onReorder?: (key: string, before: string | null) => void;
  renderHeader?: (col: Column, index: number) => ReactNode;
  headerTail?: ReactNode;
  /** Each column's group-footer figure (lib/ui/sections.ts footerKinds). */
  footerKinds?: ReadonlyMap<string, SummaryKind>;
  /** A grouped table's section header, drawn by the caller (rename, colour, menu); the plain one otherwise. */
  renderGroupHeader?: (g: { key: unknown; label: string; colour?: string; count: number; collapsed: boolean; section: Section | null; toggle: () => void; select?: ReactNode }) => ReactNode;
  /** May answer whether the move went through; the row moves at once and slides back when it didn't. */
  onMoveToGroup?: (recordId: Id, key: unknown) => void | Promise<boolean | void>;
  groupTargets?: ReadonlyArray<{ key: unknown; label: string; colour?: string }>;
  /**
   * Before `before` (null: last). Answering false puts the groups back at once; otherwise the new order holds
   * until the board re-reads it.
   */
  onReorderGroup?: (key: unknown, before: unknown) => void | Promise<unknown>;
  /** A moved row lands at its group's top until the board re-reads; without a sort, in record order. */
  sorted?: boolean;
  /**
   * With `key`, the row lands in that group and its field changes too. It moves at once and slides back when
   * this answers false. Without a sort only: a sorted view's rows follow the sort.
   */
  onPlace?: (recordId: Id, place: Place, key?: unknown) => void | Promise<boolean | void>;
  onClearSort?: () => void;
  tints?: (row: RecordRow) => Tints | null;
  selection?: RowSelection;
  onCells?: (req: CellsRequest) => void;
  /** As `${recordId}:${column}`. */
  failedCells?: ReadonlySet<string>;
  /** One record per line. */
  onAddLines?: (groupKey: unknown, lines: string[]) => void;
  groupTail?: ReactNode;
  /** `onRow` takes the record as the server answers it. Without these a link cell only shows its chips. */
  linkApi?: LinkApi;
  onRow?: (row: RecordRow) => void;
}

/**
 * `recordIds` are the target rows, top to bottom; `grid` rows past them create records (in `group`, when the
 * table is grouped).
 */
export interface CellsRequest {
  kind: "paste" | "fill" | "clear" | "cut";
  recordIds: Id[]; columns: string[]; grid: string[][];
  group?: { key: unknown };
  /** Rows of the grid that don't fit: past the end while more rows are still to load. */
  dropped: number;
}

type GroupLook = { label: string; colour?: string };
type Item =
  | { kind: "group"; sk: string; key: unknown; look: GroupLook; count: number; section: Section | null; collapsed: boolean }
  | { kind: "row"; row: RecordRow; nav: number; sk?: string }
  | { kind: "child"; row: RecordRow; nav: number; parent: Id; defs: ObjectTypeDef; sk?: string }
  | { kind: "child-add"; parent: RecordRow; sk?: string }
  | { kind: "child-head"; defs: ObjectTypeDef; sk?: string }
  | { kind: "note"; text: string; sk?: string }
  | { kind: "more"; sk: string; key: unknown; remaining: number; loaded: boolean }
  | { kind: "add"; sk: string; key: unknown }
  | { kind: "summary"; sk: string; section: Section }
  | { kind: "slot"; sk: string; row: RecordRow }
  /**
   * Space above the folded groups, so a grabbed header stays under the pointer when the list is too short to
   * scroll it there.
   */
  | { kind: "lead"; size: number }
  | { kind: "gap" }
  | { kind: "tail" };

const ROW_HEIGHT = 32; // Keep in sync with --sx-row-h for virtual scrolling and page navigation.
const SIZE: Record<Item["kind"], number> = { group: 40, row: ROW_HEIGHT, child: ROW_HEIGHT, "child-add": ROW_HEIGHT, "child-head": 30, note: ROW_HEIGHT, more: ROW_HEIGHT, add: ROW_HEIGHT, summary: 40, slot: ROW_HEIGHT, lead: 0, gap: 16, tail: 52 };
const SSR_RECT = { width: 1280, height: 720 };
/** On a phone, the narrowest a column beside the pinned ID and title is drawn (a status's words still fit). */
const NARROW_MIN = 96;
const skOf = (key: unknown) => JSON.stringify(key ?? null);
const coarsePointer = () => typeof window !== "undefined" && !!window.matchMedia?.("(hover: none) and (pointer: coarse)").matches;
/**
 * Keyed by what a line is, not where it sits: keyed by index, a row added above a group's "+ Add" line
 * remounted that line closed after every item.
 */
function itemKey(it: Item, i: number): string {
  switch (it.kind) {
    case "row": return `r:${it.row.id}`;
    case "child": return `c:${it.parent}:${it.row.id}`;
    case "child-add": return `ca:${it.parent.id}`;
    case "group": case "more": case "add": case "summary": case "slot": return `${it.kind}:${it.sk}`;
    default: return `${it.kind}:${i}`;
  }
}

function groupKey(row: RecordRow, groupBy: Operand): unknown {
  if ("attr" in groupBy) {
    const map: Record<string, unknown> = { created_by: row.createdBy, updated_by: row.updatedBy, board: row.boardId };
    return map[groupBy.attr] ?? null;
  }
  return row.values[groupBy.field] ?? null;
}

export function groupLabel(key: unknown, groupBy: Operand, defs: ObjectTypeDef, people: readonly Person[], teams: readonly TeamRef[]): GroupLook {
  if (key === null || key === undefined) return { label: "Not set" };
  if ("attr" in groupBy) return { label: people.find((p) => p.id === key)?.name ?? String(key) };
  const f = defs.fields.find((x) => x.key === groupBy.field);
  if (!f) return { label: String(key) };
  if (f.type === "status") { const s = defs.stages.get(f.id)?.find((x) => x.key === key); return { label: s?.label ?? "Unknown stage", colour: s?.colour }; }
  if (f.type === "select") { const c = f.options.choices?.find((x) => x.id === key); return { label: c?.label ?? "Unknown option", colour: c?.colour }; }
  if (f.type === "person") return { label: people.find((p) => p.id === key)?.name ?? "Someone" };
  if (f.type === "team") return { label: teams.find((t) => t.id === key)?.name ?? "A team" };
  if (f.type === "checkbox") return { label: key ? "Ticked" : "Not ticked" };
  return { label: String(key) };
}

/** The table's handlers, stable across renders (a ref behind them), so memoised rows skip re-rendering on scroll. */
interface RowActions {
  select: (pos: Pos, extend?: boolean) => void;
  /**
   * `target` is what was pressed: a checkbox, a star or a face's mark answers the click itself instead of
   * opening an editor.
   */
  edit: (pos: Pos, target?: HTMLElement) => void;
  /** A save that didn't go through, tried again with the same value. */
  retry: (recordId: Id, column: string) => void;
  commit: (recordId: Id, column: string, value: unknown) => void; cancel: () => void; open: (recordId: Id) => void; toggle: (row: RecordRow) => void;
  /** The grip arms a drag as the pointer reaches it, so nothing is registered per row when the board paints. */
  arm?: (row: RecordRow, grip: HTMLElement) => void;
  targets?: () => ReadonlyArray<{ key: unknown; label: string; colour?: string }>;
  moveTo?: (row: RecordRow, key: unknown) => void;
  /** "sorted" when the view's sort holds the order, null when this person can't place the row. */
  order?: (row: RecordRow, sk: string) => { up: boolean; down: boolean; bottom: boolean } | "sorted" | null;
  step?: (row: RecordRow, sk: string, how: "up" | "down" | "top" | "bottom") => void;
  clearSort?: () => void;
  linkApi?: () => LinkApi | undefined;
  row?: (row: RecordRow) => void;
}

/** The grip's menu is the keyboard path to the moves its drag makes. */
function RowGrip({ row, sk, actions }: { row: RecordRow; sk: string; actions: RowActions }) {
  // An ungrouped table's grips stay out of the tab order (a stop on every row): the grid's own keys move a row.
  return (
    <LazyMenu className="sx-row-grip" label={`Move ${row.displayId}`} title="Drag to move, or press for more (Alt+Shift+Up and Down move it)"
      tabIndex={sk ? undefined : -1}
      icon={<GripVertical {...ICON_SM} aria-hidden />} panelClass="sx-group-menu-panel"
      onPointerEnter={(e) => actions.arm!(row, e.currentTarget)} onPointerDown={(e) => actions.arm!(row, e.currentTarget)}>
      <GripMenu row={row} sk={sk} actions={actions} />
    </LazyMenu>
  );
}

/** Drawn only when it opens: a board draws a grip on every row. */
function GripMenu({ row, sk, actions }: { row: RecordRow; sk: string; actions: RowActions }) {
  const order = actions.order?.(row, sk) ?? null;
  const targets = actions.targets?.() ?? [];
  const step = (how: "up" | "down" | "top" | "bottom") => () => actions.step?.(row, sk, how);
  return <>
    {order === "sorted" ? <>
      <div className="sx-menu-label" role="presentation">Sorted: rows follow the sort</div>
      <MenuItem onSelect={() => actions.clearSort?.()}><ListRestart {...ICON_SM} aria-hidden />Clear the sort to move rows by hand</MenuItem>
    </> : order && <>
      <MenuItem disabled={!order.up} onSelect={step("up")}><ArrowUp {...ICON_SM} aria-hidden />Move up</MenuItem>
      <MenuItem disabled={!order.down} onSelect={step("down")}><ArrowDown {...ICON_SM} aria-hidden />Move down</MenuItem>
      <MenuItem disabled={!order.up} onSelect={step("top")}><ArrowUpToLine {...ICON_SM} aria-hidden />Move to the top</MenuItem>
      <MenuItem disabled={!order.bottom} onSelect={step("bottom")}><ArrowDownToLine {...ICON_SM} aria-hidden />Move to the bottom</MenuItem>
    </>}
    {targets.length > 0 && <>
      <div className="sx-menu-label" role="presentation">Move to group</div>
      {targets.map((t) => (
        <MenuItem key={JSON.stringify(t.key)} onSelect={() => actions.moveTo?.(row, t.key)}>
          <span className="wl-dot" data-colour={t.colour ?? "grey"} aria-hidden="true" />{t.label}
        </MenuItem>
      ))}
    </>}
  </>;
}

/** One slot of a windowed row: a column (with its index in `cols`, and its sticky offset when pinned), or a spacer. */
export type Slot = { col: Column; ci: number; pin?: number } | { spacer: "l" | "r" };

type CellProps = {
  row: RecordRow; col: Column; ci: number; pin?: number; nav: number; selected: boolean; editing: boolean; flash: boolean;
  defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[]; lead?: ReactNode; describe?: string; actions: RowActions;
  accounts?: ReadonlyArray<{ id: Id; name: string }>;
  inRange?: boolean; failed?: boolean; tint?: { colour: string; name: string | null };
  /** `seed`: the key that started the edit. */
  editable?: boolean; unsaved?: boolean; seed?: string;
};

const ATTR_PERSON = (defs: ObjectTypeDef, key: string): FieldDef => ({ ...TITLE_FIELD(defs), id: key, key, name: key === "created_by" ? "Created by" : "Updated by", type: "person", required: false });
const TITLE_FIELD = (defs: ObjectTypeDef): FieldDef => ({ id: "title", objectTypeId: defs.id, key: "title", name: "Title", type: "text", options: {}, required: true, isUnique: false, defaultValue: null, validation: null, locked: false, position: 0, columnName: null, conversionId: null, archivedAt: null });

const CENTRED: ReadonlySet<FieldDef["type"]> = new Set(["status", "select", "person", "people", "team", "date", "datetime", "date_range", "checkbox", "rating", "multi_select", "tags"]);
const RIGHT: ReadonlySet<FieldDef["type"]> = new Set(["number", "currency", "percent", "duration"]);
export function alignOf(col: Column): "center" | "end" | undefined {
  if (!col.field && (col.key === "created_by" || col.key === "updated_by")) return "center";
  const t = col.field?.type === "formula" || col.field?.type === "rollup" || col.field?.type === "lookup" ? col.field.options.resultType : col.field?.type;
  if (!t) return undefined;
  return CENTRED.has(t as FieldDef["type"]) ? "center" : RIGHT.has(t as FieldDef["type"]) ? "end" : undefined;
}
/** Whether this cell is the record's deadline, past, on a record its status hasn't finished. */
function isLate(defs: ObjectTypeDef, field: FieldDef, row: RecordRow): boolean {
  const { deadline } = rolesOf(defs);
  if (deadline.field?.id !== field.id) return false;
  const value = row.values[field.key] as string | { end: string } | null | undefined;
  const due = typeof value === "object" ? value?.end : value;
  if (!due) return false;
  const status = deadline.status;
  const stage = status && defs.stages.get(status.id)?.find((s) => s.key === row.values[status.key]);
  if (stage?.category === "done" || stage?.category === "cancelled") return false;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return due.length === 10 ? due < today : Date.parse(due) < now.getTime();
}

const WORDS: ReadonlySet<FieldDef["type"]> = new Set(["text", "long_text", "email", "url", "phone"]);
const FILLED: ReadonlySet<FieldDef["type"]> = new Set(["status", "select"]);

const Cell = memo(function Cell({ row, col, ci, pin, nav, selected, editing, flash, defs, people, teams, lead, describe, actions, inRange, failed, tint, accounts, editable, unsaved, seed }: CellProps) {
  // The same value again (a label picked twice, a box left as it was) is not a save: no write, no flash.
  const onCommit = (column: string, value: unknown) => {
    const was = column === "title" ? row.title : col.field ? cellValue(row, col) : undefined;
    if (JSON.stringify(was ?? null) === JSON.stringify(value ?? null)) return actions.cancel();
    actions.commit(row.id, column, value);
  };
  const onCancel = actions.cancel;
  const onOpen = () => actions.open(row.id);
  const id = `wl-cell-${nav}-${ci}`;
  const ref = useRef<HTMLDivElement>(null);
  const kind = col.field?.type;
  const fill = !!kind && FILLED.has(kind);
  let content: ReactNode;
  let floating: ReactNode = null;
  const display = () => {
    if (col.field) {
      const v = cellValue(row, col);
      // An empty label cell is still a block you can press.
      if (fill && (v === null || v === undefined) && !row.ai?.[col.field.key]) return <span className="sx-fill" data-empty="" aria-label="Empty" />;
      const shown = <FieldValue field={col.field} value={v} defs={defs} people={people} teams={teams} onOpen={actions.open} ai={row.ai?.[col.field.key]} cell removable={editable} />;
      return isLate(defs, col.field, row) ? <>{shown} <span className="sx-late">Late</span></> : shown;
    }
    if (col.key === "title") {
      return <>
        <span className="sx-title-text">{row.title}</span>
        <button type="button" tabIndex={-1} className="sx-open" aria-label={`Open ${row.title}`} title="Open" onClick={(e) => { e.stopPropagation(); onOpen(); }} />
      </>;
    }
    if (col.key === "created_at" || col.key === "updated_at") return formatDateTime(cellValue(row, col) as Date);
    if (col.key === "created_by" || col.key === "updated_by") return <FieldValue field={ATTR_PERSON(defs, col.key)} value={cellValue(row, col)} defs={defs} people={people} teams={teams} cell />;
    if (col.key === "client_account") return accounts?.find((a) => a.id === row.clientAccountId)?.name ?? "";
    return String(cellValue(row, col) ?? "");
  };
  if (selected && editing && col.key === "title") {
    content = <FieldEditor field={TITLE_FIELD(defs)} value={row.title} defs={defs} people={people} teams={teams} seed={seed} onCommit={(v) => (v ? onCommit("title", v) : onCancel())} onCancel={onCancel} />;
  } else if (selected && editing && col.field && isLinkField(col.field) && actions.linkApi?.()) {
    content = display();
    floating = (
      <FloatingEditor anchorRef={ref} label={`Edit ${col.field.name}`} onCancel={onCancel}>
        <LinkPicker field={col.field} recordId={row.id} cell={cellValue(row, col)} api={actions.linkApi()!} onRow={(r) => actions.row?.(r)} onOpen={actions.open} onClose={onCancel} />
      </FloatingEditor>
    );
  } else if (selected && editing && col.field && floats(col.field)) {
    content = display();
    floating = (
      <FloatingEditor anchorRef={ref} label={`Edit ${col.field.name}`} onCancel={onCancel}>
        <FieldEditor field={col.field} value={cellValue(row, col)} defs={defs} people={people} teams={teams} seed={seed} onCommit={(v) => onCommit(col.key, v)} onCancel={onCancel} />
      </FloatingEditor>
    );
  } else if (selected && editing && col.field) {
    content = <FieldEditor field={col.field} value={cellValue(row, col)} defs={defs} people={people} teams={teams} seed={seed} onCommit={(v) => onCommit(col.key, v)} onCancel={onCancel} />;
  } else {
    content = display();
  }
  const desc = [describe, tint?.name].filter(Boolean).join(". ") || undefined;
  // An attribute, so no element per cell.
  const full = !editing && (col.key === "title" ? row.title : kind && WORDS.has(kind) ? (cellValue(row, col) as string | null) ?? undefined : undefined);
  return (
    <div ref={ref} id={id} role="gridcell" aria-colindex={ci + 1} aria-selected={selected}
      className={`wl-cell${col.key === "title" ? " wl-cell-title" : col.key === "number" ? " wl-cell-id" : ""}${fill ? " sx-cell-fill" : ""}`}
      data-align={alignOf(col)} data-kind={kind} data-editable={editable || undefined}
      data-editing={editing || undefined} data-flash={flash || undefined} data-pin={pin !== undefined || undefined}
      data-in-range={inRange || undefined} data-failed={failed || unsaved || undefined} data-cell-tint={tint?.colour}
      title={tint?.name ?? (full ? full.slice(0, 500) : undefined)} aria-description={desc}
      // Else a screen reader reads the grip and the open mark with it: "Move JOB-1 Fit the racking Open Fit the racking".
      aria-label={col.key === "title" && !editing && !unsaved ? row.title : undefined}
      style={pin !== undefined ? { left: pin } : undefined}
      onClick={(e) => {
        actions.select({ row: nav, col: ci }, e.shiftKey);
        // A control inside the cell (a link, the sub-item chevron, an open editor) keeps its own click.
        const inner = (e.target as HTMLElement).closest("button, a, input, textarea, select, [role='button'], [role='checkbox'], [role='option']");
        if (!e.shiftKey && !e.metaKey && !e.ctrlKey && !editing && !(inner && inner !== e.currentTarget)) actions.edit({ row: nav, col: ci }, e.target as HTMLElement);
      }}>
      {lead}
      {content}
      {(col.field || col.key === "title") && <CellActivity record={row.id} field={col.field?.id ?? "title"} editing={editing} />}
      {unsaved && !editing && (
        <button type="button" tabIndex={-1} className="sx-retry" aria-label={`Not saved. Retry ${col.label}`} title="Not saved. Press to try again"
          onClick={(e) => { e.stopPropagation(); actions.retry(row.id, col.key); }} />
      )}
      {floating}
    </div>
  );
});

type RowCellsProps = {
  row: RecordRow; nav: number; slots: Slot[]; defs: ObjectTypeDef; childDefs?: ObjectTypeDef; sub?: SubColumns | null; people: readonly Person[]; teams: readonly TeamRef[];
  selectedCol: number; editing: boolean; flashCol: string | null; childCount: number; open: boolean; canAddChild: boolean; actions: RowActions;
  grip: boolean;
  /** The row's group, "" in an ungrouped table. */
  sk: string;
  range: string | null; failedCols: string | null; cellTints: Tints["cells"] | null;
  accounts?: ReadonlyArray<{ id: Id; name: string }>;
  /** `editableCols` is by index; `unsavedCols` holds the column keys whose save didn't go through. */
  editableCols: readonly boolean[]; unsavedCols: string | null; seed?: string;
};

/** Memoised: scrolling re-renders only the rows that come into view. */
const RowCells = memo(function RowCells({ row: r, nav, slots, defs, childDefs, sub = null, people, teams, selectedCol, editing, flashCol, childCount: n, open, canAddChild, actions, grip, sk, range, failedCols, cellTints, accounts, editableCols, unsavedCols, seed }: RowCellsProps) {
  const [c0, c1] = range ? range.split(":").map(Number) as [number, number] : [-1, -2];
  const failedSet = failedCols ? new Set(failedCols.split("|")) : null;
  const unsavedSet = unsavedCols ? new Set(unsavedCols.split("|")) : null;
  return <>{slots.map((slot) => {
    if ("spacer" in slot) return <div key={slot.spacer} aria-hidden="true" className="sx-col-spacer" />;
    const { col, ci, pin } = slot;
    // A sub-item shows the columns it shares by key and type, or the view's own sub-item columns.
    const childCol = childDefs ? subItemColumn(col, childDefs, sub) : col;
    let lead: ReactNode = null;
    if (col.key === "title") {
      // The chevron is pointer sugar (aria-hidden): screen readers and keyboards get the row's
      // aria-expanded, the title's description and Alt+→ / Alt+←, and cell text stays the title.
      const chevron = childDefs ? <CornerDownRight {...ICON_SM} aria-hidden className="sx-child-mark" />
        : n > 0 || (canAddChild && open) ? (
          <span className="sx-expand" aria-hidden="true" data-open={open || undefined} data-count={n > 0 ? n : undefined}
            title={`${open ? "Hide" : "Show"} sub-items (Alt+${open ? "←" : "→"})`}
            onClick={(e) => { e.stopPropagation(); actions.toggle(r); }}>
            <ChevronRight {...ICON_SM} className="sx-chevron" />
          </span>
        ) : canAddChild ? (
          <span className="sx-expand sx-expand-ghost" aria-hidden="true" title="Add a sub-item (Alt+→)"
            onClick={(e) => { e.stopPropagation(); actions.toggle(r); }} />
        ) : <span className="sx-expand-pad" aria-hidden="true" />;
      lead = grip && !childDefs && actions.arm ? <><RowGrip row={r} sk={sk} actions={actions} />{chevron}</> : chevron;
    }
    if (!childCol) return <div key={col.key} role="gridcell" aria-colindex={ci + 1} className="wl-cell" data-pin={pin !== undefined || undefined} style={pin !== undefined ? { left: pin } : undefined} />;
    const selected = selectedCol === ci;
    return (
      <Cell key={col.key} row={r} col={childCol} ci={ci} pin={pin} nav={nav} selected={selected} editing={selected && editing && !childDefs}
        flash={flashCol === col.key} defs={childDefs ?? defs} people={people} teams={teams} lead={lead} accounts={accounts}
        inRange={ci >= c0 && ci <= c1} failed={!!failedSet?.has(col.key)} tint={childDefs ? undefined : cellTints?.get(col.key)}
        editable={!childDefs && !!editableCols[ci]} unsaved={!!unsavedSet?.has(col.key)} seed={selected && editing ? seed : undefined}
        describe={col.key === "title" && !childDefs && n > 0 ? `${n} sub-items. Alt+Right shows them, Alt+Left hides them.` : undefined}
        actions={actions} />
    );
  })}</>;
});

function HeaderCell({ col, ci, pin, onAction, custom, resizable, onResizeStart, onResetWidth, onArm, dragging, landed }: {
  col: Column; ci: number; pin?: number; onAction?: TableViewProps["onColumnAction"]; custom?: ReactNode;
  resizable: boolean; onResizeStart: (e: ReactPointerEvent) => void; onResetWidth: () => void;
  /** A press without moving is still a click. */
  onArm?: (el: HTMLElement) => void; dragging: boolean; landed?: boolean;
}) {
  const f = col.field;
  const sortable = f ? SORTABLE.includes(f.type) : true;
  const groupable = !!f && GROUPABLE.includes(f.type) && !!f.columnName;
  return (
    <div role="columnheader" aria-colindex={ci + 1} className="wl-cell sx-head-cell" data-col={col.key} data-align={alignOf(col)} data-pin={pin !== undefined || undefined}
      data-dragging={dragging || undefined} data-landed={landed || undefined} style={pin !== undefined ? { left: pin } : undefined}
      onPointerEnter={onArm ? (e) => onArm(e.currentTarget) : undefined} onPointerDown={onArm ? (e) => onArm(e.currentTarget) : undefined}>
      {custom ?? (<>
        <span className="sx-head-label" title={col.label}>{col.label}</span>
        {onAction && (
          <Menu>
            <MenuTrigger className="sx-head-menu" aria-label={`${col.label} column options`}><ChevronDown {...ICON_SM} aria-hidden /></MenuTrigger>
            <MenuContent align="end">
              {sortable && <MenuItem onSelect={() => onAction(col.key, "asc")}><ArrowUpNarrowWide {...ICON_SM} aria-hidden />Sort ascending</MenuItem>}
              {sortable && <MenuItem onSelect={() => onAction(col.key, "desc")}><ArrowDownWideNarrow {...ICON_SM} aria-hidden />Sort descending</MenuItem>}
              {groupable && <MenuItem onSelect={() => onAction(col.key, "group")}><Rows3 {...ICON_SM} aria-hidden />Group by {col.label}</MenuItem>}
              {col.key !== "title" && <MenuItem onSelect={() => onAction(col.key, "hide")}><EyeOff {...ICON_SM} aria-hidden />Hide column</MenuItem>}
            </MenuContent>
          </Menu>
        )}
      </>)}
      {resizable && (
        <span className="sx-col-resize" aria-hidden="true" title="Drag to resize; double-click to reset" onPointerDown={(e) => { e.stopPropagation(); onResizeStart(e); }}
          onDoubleClick={(e) => { e.stopPropagation(); onResetWidth(); }} />
      )}
    </div>
  );
}

/**
 * A drawn box, not a native <input>: a form control in every row costs first paint on a 10k board. The
 * keyboard path is the grid's own Space / Shift+Space / Ctrl+A, so the box stays out of the tab order.
 */
function SelectBox({ state, label, onToggle }: { state: Tri; label: string; onToggle: (shift: boolean) => void }) {
  return (
    <span role="checkbox" className="sx-select-box" aria-label={label} aria-checked={state === "all" ? true : state === "some" ? "mixed" : false}
      onClick={(e) => { e.stopPropagation(); if (e.shiftKey) window.getSelection()?.removeAllRanges(); onToggle(e.shiftKey); }} />
  );
}
const SELECT_W = 36;

/** Columns before this many px past the window are drawn, so a quick scroll doesn't show blanks. */
const OVERSCAN_PX = 360;
const TAIL_PX = 52;
/** The header keeps the same inset. */
const GROUP_PAD = 6;

export function TableView(props: TableViewProps) {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 600px)");
    if (!media) return;
    const sync = () => setPhone(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const [grid, setGrid] = useState(false);
  // An empty board has no cards to show as a table, nor the row to type into: only what to do about it.
  if (phone && !grid && props.empty) return <div className="sx-phone-table">{props.empty}</div>;
  return <>
    {phone && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-table-layout" onClick={() => setGrid(!grid)}>
      {grid ? "Show cards" : "Show table"}
    </button>}
    {phone && !grid ? <PhoneTable {...props} /> : <TableGrid {...props} />}
  </>;
}

function PhoneTable({ defs, columns, people, teams, onOpen, rows, sections, groupBy, collapsed, onToggleSection, onSectionMore, hasMore, onLoadMore }: TableViewProps) {
  const status = rolesOf(defs).status;
  const fields = resolveColumns(defs, columns).flatMap((c) => c.field && c.field.id !== status?.id ? [c.field] : []).slice(0, 3);
  function card(row: RecordRow) {
    const opts = { row, defs, people, teams, onOpen, canEdit: false };
    return (
      <article key={row.id} className="wl-card" data-record={row.id}
        onClick={(event) => { if (!(event.target as Element).closest(CARD_ACTS)) onOpen(row.id); }}>
        <div className="sx-card-top">
          <button type="button" className="wl-card-title" onClick={() => onOpen(row.id)}>{row.title}</button>
          <span className="wl-cell-id">{row.displayId}</span>
        </div>
        {status && <CardField {...opts} field={status} variant="pill" />}
        {fields.map((field) => <CardField key={field.id} {...opts} field={field} />)}
      </article>
    );
  }
  return <div className="sx-phone-table">
    {sections && groupBy ? sections.map((s) => {
      const sk = skOf(s.key), shut = !!collapsed?.has(sk);
      return <section key={sk}>
        <h2 className="sx-pane-title">
          <button type="button" className="sx-phone-group" aria-expanded={!shut} onClick={() => onToggleSection?.(sk)}>
            <ChevronRight {...ICON_SM} aria-hidden className="sx-chevron" />
            <span>{groupLabel(s.key, groupBy, defs, people, teams).label} ({s.count})</span>
          </button>
        </h2>
        {!shut && s.rows.map(card)}
        {!shut && (!s.loaded || s.nextCursor) && <button type="button" className="fx-btn fx-btn-secondary" onClick={() => onSectionMore?.(s.key)}>Show more</button>}
      </section>;
    }) : <>
      {rows.map(card)}
      {hasMore && <button type="button" className="fx-btn fx-btn-secondary" onClick={onLoadMore}>Show more</button>}
    </>}
  </div>;
}

function TableGrid(props: TableViewProps) {
  const { defs, rows, groupBy, groups, sections, people, teams, hasMore, onLoadMore, onCommit, onOpen, canEdit, initialRect } = props;
  const noun = props.noun ?? defs.name.toLowerCase();
  const nouns = props.nouns ?? defaultPlural(noun);
  const cols = useMemo(() => resolveColumns(defs, props.columns), [defs, props.columns]);
  const sub = useMemo(() => subColumnsOf(cols, props.subColumns), [cols, props.subColumns]);
  const collapsed = props.collapsed ?? EMPTY;
  const sel = props.selection;
  const selW = sel ? SELECT_W : 0;

  const [expanded, setExpanded] = useState<ReadonlySet<Id>>(EMPTY_IDS);
  const [children, setChildren] = useState<Record<Id, Children | "loading" | { error: string }>>({});
  const toggleChildren = useCallback((r: RecordRow) => {
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(r.id)) { next.delete(r.id); return next; }
      next.add(r.id);
      return next;
    });
    // Read each time they are opened: one changed since, or a read that failed, isn't shown as it was.
    const had = children[r.id];
    if (!expanded.has(r.id) && had !== "loading" && props.loadChildren) {
      if (!had || "error" in had) setChildren((c) => ({ ...c, [r.id]: "loading" }));
      void props.loadChildren(r.id).then((res) => setChildren((c) => ({ ...c, [r.id]: res.ok && res.data ? res.data : { error: res.error ?? "Couldn't load the sub-items." } })));
    }
  }, [children, expanded, props]);
  // A record made, moved, archived or put under another may belong here, from any board. A list that can't be
  // read just then stays as it is.
  const listRef = useRef({ children, expanded, load: props.loadChildren });
  listRef.current = { children, expanded, load: props.loadChildren };
  const childTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (childTimer.current) clearTimeout(childTimer.current); }, []);
  const openLists = () => Object.entries(listRef.current.children).flatMap(([id, c]) => (listRef.current.expanded.has(id) && typeof c === "object" && "rows" in c ? [[id, c] as const] : []));
  const rereadLists = () => {
    if (!openLists().length) return;
    childTimer.current ??= setTimeout(() => {
      childTimer.current = null;
      for (const [id] of openLists()) void listRef.current.load?.(id).then((res) => { if (res.ok && res.data) setChildren((c) => ({ ...c, [id]: res.data! })); });
    }, 400);
  };
  useLive({
    onChange: (changes) => { const shown = new Set(openLists().flatMap(([, c]) => c.rows.map((r) => r.id))); if (changes.some((c) => shown.has(c.id) || MOVES_CHILDREN.has(c.kind))) rereadLists(); },
    onRevoked: (ids) => { if (openLists().some(([, c]) => c.rows.some((r) => ids.includes(r.id)))) rereadLists(); },
    onReload: rereadLists,
  }, useMemo(() => [...expanded].flatMap((id) => { const c = children[id]; return typeof c === "object" && "rows" in c ? c.rows.map((r) => r.id) : []; }), [children, expanded]));
  const addChild = useCallback(async (parent: RecordRow, title: string) => {
    const made = await props.onAddChild?.(parent, title);
    if (!made) return false;
    setChildren((c) => {
      const cur = c[parent.id];
      const base: Children = cur && typeof cur === "object" && "rows" in cur ? cur : { rows: [], types: {} };
      return { ...c, [parent.id]: { rows: [...base.rows, made], types: { ...base.types, [made.objectTypeId]: base.types[made.objectTypeId] ?? defs } } };
    });
    return true;
  }, [props, defs]);

  /**
   * Rows are put in order by hand only where the view has no sort and this person can place them; otherwise a
   * row only goes to another group.
   */
  const ordering = !!props.onPlace && !props.sorted;
  /**
   * `overSk` null: off the grid, and without `ordering` its own group too. `at` (with `ordering`): where it
   * lands among that group's other rows, null when that is where it already is.
   */
  const [rowDrag, setRowDrag] = useState<{ row: RecordRow; fromSk: string; overSk: string | null; at: number | null } | null>(null);
  /** Drawn at `place` until the rows on screen agree, or slid back when the move was refused. */
  const [moves, setMoves] = useState<ReadonlyMap<Id, Move>>(EMPTY_MOVES);
  /**
   * `to` is where the group would land, worked out from the strips' places when the drag began; `held` keeps the
   * new order on screen until the board re-reads it.
   */
  const [groupDrag, setGroupDrag] = useState<{ sk: string; order: string[]; to: number; boxes: Map<string, Box>; grabY: number; lead: number; held?: boolean } | null>(null);
  /** `before` null: last. */
  const [colDrag, setColDrag] = useState<{ key: string; before: string | null; x: number; top: number; height: number } | null>(null);
  // The drag handlers read these refs, written as the state is set: a quick pointer's dragover can arrive before
  // React has drawn the state it set, and a handler reading the drawn state would miss the drag altogether.
  const rowRef = useRef(rowDrag), colRef = useRef(colDrag), groupRef = useRef(groupDrag);
  const putRow = (v: typeof rowDrag) => { rowRef.current = v; setRowDrag(v); };
  const putCol = (v: typeof colDrag) => { colRef.current = v; setColDrag(v); };
  const putGroup = (v: typeof groupDrag) => { groupRef.current = v; setGroupDrag(v); };
  const [landedRow, settleRow] = useSettle();
  const [landedCol, settleCol] = useSettle(700);
  const [landedGroup, settleGroup] = useSettle(700);
  /** Where a row lands in a group: in record order (the board's own when it has no sort), else at the top until it re-reads. */
  const landAt = useCallback((rs: readonly RecordRow[], row: RecordRow) => {
    if (props.sorted) return 0;
    const i = rs.findIndex((r) => r.id > row.id);
    return i < 0 ? rs.length : i;
  }, [props.sorted]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    let nav = 0;
    // A row dropped on another group shows there at once, in the place it will have.
    const latestRow = moves.size && sections ? new Map(sections.flatMap((x) => x.rows.map((r) => [r.id, r] as const))) : null;
    const rowsIn = (rows0: RecordRow[], sk: string): RecordRow[] => {
      if (!moves.size) return rows0;
      let rs = rows0.filter((r) => { const m = moves.get(r.id); return !m || (m.to === sk && !m.place); });
      for (const [id, m] of moves) {
        if (m.to !== sk || (!m.place && rs.some((r) => r.id === id))) continue;
        const r = latestRow?.get(id) ?? rows0.find((x) => x.id === id) ?? m.row;
        if (m.place) { rs = placeIn(rs, r, m.place); continue; }
        const at = landAt(rs, r);
        rs = [...rs.slice(0, at), r, ...rs.slice(at)];
      }
      return rs;
    };
    const pushRow = (r: RecordRow, sk?: string) => {
      out.push({ kind: "row", row: r, nav: nav++, sk });
      if (!expanded.has(r.id)) return;
      const c = children[r.id];
      if (c === "loading" || !c) out.push({ kind: "note", text: "Loading sub-items…", sk });
      else if ("error" in c) out.push({ kind: "note", text: c.error, sk });
      else {
        if (c.rows.length) out.push({ kind: "child-head", defs: c.types[c.rows[0]!.objectTypeId] ?? defs, sk });
        for (const child of c.rows) out.push({ kind: "child", row: child, nav: nav++, parent: r.id, defs: c.types[child.objectTypeId] ?? defs, sk });
        if (!c.rows.length && !props.onAddChild) out.push({ kind: "note", text: "No sub-items you can see.", sk });
      }
      if (props.onAddChild && canEdit) out.push({ kind: "child-add", parent: r, sk });
    };
    if (groupBy && sections) {
      // While a group is dragged, every group is a strip and they stand in the order the drop would give.
      const bySk = new Map(sections.map((x) => [skOf(x.key), x] as const));
      const order = groupDrag ? [...movedOrder(groupDrag.order, groupDrag.sk, groupDrag.to), ...[...bySk.keys()].filter((k) => !groupDrag.order.includes(k))] : [...bySk.keys()];
      if (groupDrag?.lead) out.push({ kind: "lead", size: groupDrag.lead });
      order.forEach((sk, i) => {
        const s = bySk.get(sk);
        if (!s) return;
        const shut = !!groupDrag || collapsed.has(sk);
        const rs = rowsIn(s.rows, sk);
        if (i > 0) out.push({ kind: "gap" });
        out.push({ kind: "group", sk, key: s.key, look: groupLabel(s.key, groupBy, defs, people, teams), count: s.count + rs.length - s.rows.length, section: s, collapsed: shut });
        if (shut) return;
        // Under a sort, a row dropped on another group opens a slot where the sort puts it.
        const slot = rowDrag && !ordering && rowDrag.overSk === sk ? landAt(rs, rowDrag.row) : -1;
        rs.forEach((r, j) => {
          if (j === slot) out.push({ kind: "slot", sk, row: rowDrag!.row });
          pushRow(r, sk);
        });
        if (slot === rs.length) out.push({ kind: "slot", sk, row: rowDrag!.row });
        if (!s.loaded || s.nextCursor) out.push({ kind: "more", sk, key: s.key, remaining: s.count - s.rows.length, loaded: s.loaded });
        if (canEdit && props.onAddInSection) out.push({ kind: "add", sk, key: s.key });
        out.push({ kind: "summary", sk, section: s });
      });
      if (props.groupTail) out.push({ kind: "tail" });
      return out;
    }
    if (groupBy) {
      // No sections (an older caller): headers dropped into one stream.
      let last: string | undefined;
      for (const r of rows) {
        const key = groupKey(r, groupBy);
        const k = skOf(key);
        if (k !== last) {
          last = k;
          out.push({ kind: "group", sk: k, key, look: groupLabel(key, groupBy, defs, people, teams), count: groups?.find((g) => skOf(g.key) === k)?.count ?? 0, section: null, collapsed: false });
        }
        pushRow(r, k);
      }
      return out;
    }
    for (const r of rowsIn(rows, "")) pushRow(r);
    // Only once every row is loaded.
    if (canEdit && props.onAddInSection && !props.hasMore) out.push({ kind: "add", sk: "", key: undefined });
    return out;
  }, [rows, sections, groupBy, groups, defs, people, teams, collapsed, expanded, children, canEdit, props.onAddChild, props.onAddInSection, props.groupTail, props.hasMore,
    moves, groupDrag, rowDrag?.overSk, rowDrag?.row, landAt, ordering]); // eslint-disable-line react-hooks/exhaustive-deps
  // The virtualizer also positions decorative headings, gaps and drag previews.
  const ariaRows = useMemo(() => {
    let count = 1;
    const indices = items.map(({ kind }) => {
      if (kind === "child-head" || kind === "gap" || kind === "lead" || kind === "slot") return undefined;
      return ++count;
    });
    return { count, indices };
  }, [items]);
  const navItems = useMemo(() => items.flatMap((it, i) => (it.kind === "row" || it.kind === "child" ? [i] : [])), [items]);
  const { groupRows, rowAt, lineOf } = useMemo(() => {
    const groupRows = new Map<string, RecordRow[]>();
    const rowAt = new Map<Id, number>();
    const lineOf = new Map<string, { nav: number; sk?: string }>();
    items.forEach((it, i) => {
      if (it.kind === "row" || it.kind === "child") lineOf.set(itemKey(it, i), { nav: it.nav, sk: it.sk });
      if (it.kind !== "row") return;
      const sk = it.sk ?? "";
      const list = groupRows.get(sk);
      if (list) list.push(it.row); else groupRows.set(sk, [it.row]);
      rowAt.set(it.row.id, i);
    });
    return { groupRows, rowAt, lineOf };
  }, [items]);
  const navCount = navItems.length;
  const lookOf = useMemo(() => new Map(items.flatMap((it) => (it.kind === "group" ? [[it.sk, it.look] as const] : []))), [items]);
  const distField = useMemo(() => {
    const shown = cols.find((c) => c.field?.type === "status" && !(groupBy && "field" in groupBy && groupBy.field === c.key));
    return shown?.field ?? null;
  }, [cols, groupBy]);
  const looks = useMemo(() => stageLooksOf(defs, distField), [defs, distField]);

  /**
   * The active cell is held by its record, not by its line: a row added or taken away above it moved every line,
   * so what was being typed went on in the next record. A record that goes to another group leaves the cell
   * where it stood, unless it is being edited.
   */
  const [held, setHeld] = useState<Held>({ row: 0, col: 0, key: null, sk: undefined });
  const [editingOn, setEditing] = useState(false);
  const holdAt = (p: Pos): Held => { const it = items[navItems[p.row] ?? -1]; return { row: p.row, col: p.col, key: it ? itemKey(it, 0) : null, sk: it && "sk" in it ? it.sk : undefined }; };
  const holdRef = useRef(holdAt);
  holdRef.current = holdAt;
  const setPos = useCallback((next: Pos | ((p: Pos) => Pos)) => setHeld((h) => holdRef.current(typeof next === "function" ? next(h) : next)), []);
  const stands = held.key === null ? undefined : lineOf.get(held.key);
  const follows = !!stands && (editingOn || stands.sk === held.sk);
  const editing = editingOn && follows;
  const heldRow = follows ? stands.nav : held.row;
  const pos = useMemo<Pos>(() => ({ row: heldRow, col: held.col }), [heldRow, held.col]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // `initialRect` lets the server render the first screen of rows (they show at first contentful
  // paint, before hydration); the client starts from the same rect, so hydration matches, then measures.
  // Unique even where a line repeats (the ungrouped stream's headers, before a grouped view's sections arrive).
  const itemKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return items.map((it, i) => { const k = itemKey(it, i); const n = seen.get(k) ?? 0; seen.set(k, n + 1); return n ? `${k}#${n}` : k; });
  }, [items]);
  // The dragged row stays drawn while the grid scrolls away, so the drag keeps its source, and so does the row
  // being edited, or what was typed goes with it.
  const keep = useRef(-1);
  keep.current = rowDrag ? items.findIndex((it) => it.kind === "row" && it.row.id === rowDrag.row.id)
    : groupDrag ? items.findIndex((it) => it.kind === "group" && it.sk === groupDrag.sk) : editing ? navItems[pos.row] ?? -1 : -1;
  const rangeExtractor = useCallback((range: Range) => {
    const out = defaultRangeExtractor(range);
    const k = keep.current;
    if (k >= 0 && !out.includes(k)) { out.push(k); out.sort((a, b) => a - b); }
    return out;
  }, []);
  const [headerHeight, setHeaderHeight] = useState(34);
  const virtualizer = useVirtualizer({ count: items.length, getScrollElement: () => scrollRef.current, estimateSize: (i) => { const it = items[i]!; return it.kind === "lead" ? it.size : SIZE[it.kind]; }, getItemKey: (i) => itemKeys[i] ?? i, overscan: 10, initialRect: initialRect ?? SSR_RECT, rangeExtractor,
    // Row offsets start below the sticky header. A page down must clear it and the overlaid scrollbar.
    scrollPaddingEnd: headerHeight + HBAR_H });
  // Item kinds have different heights, so a change to the list (a section folded, sub-items opened)
  // re-measures. Not on mount: the first estimate is already right, and a second render there is paint time.
  const measuredItems = useRef(items);
  useEffect(() => {
    if (measuredItems.current === items) return;
    measuredItems.current = items;
    virtualizer.measure();
  }, [items, virtualizer]);
  // While the grid scrolls, rows don't take the pointer: rows sliding under a still pointer would
  // otherwise start a hover fade each frame. Set on the element directly, so scrolling renders nothing.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      if (!timer) el.setAttribute("data-scrolling", "");
      else clearTimeout(timer);
      timer = setTimeout(() => { timer = null; el.removeAttribute("data-scrolling"); }, 120);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { el.removeEventListener("scroll", onScroll); if (timer) clearTimeout(timer); };
  }, []);
  const virtual = virtualizer.getVirtualItems();
  const lastIndex = virtual.at(-1)?.index ?? 0;
  // Fetch the next page a page-height early (60 rows), so fast keyboard paging never waits at the end.
  useEffect(() => { if (hasMore && lastIndex >= items.length - 60) onLoadMore(); }, [hasMore, lastIndex, items.length, onLoadMore]);

  // The first paint of a board with rows, marked for measuring.
  const painted = useRef(false);
  const wireRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (painted.current || rows.length === 0) return;
    painted.current = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (document.querySelector("[data-row-index]")) performance.mark("grid-painted");
      // The drag library starts loading once the board has painted (the idle callback below is the fallback).
      setTimeout(() => wireRef.current(), 0);
    }));
  }, [rows.length]);

  // The active cell as the last move left it, which `pos` (what is drawn) can trail. Down-moves past the last
  // loaded row are kept and applied when the rows land. Every move starts from here and writes here in the same
  // step, because a press can land before the last move has rendered.
  const at = useRef<Pos>(pos);
  const started = useRef<{ row: RecordRow; column: string } | null>(null);
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  // The key a person typed on the cell to start its edit (a spreadsheet's type-to-replace).
  const [seed, setSeed] = useState<string | undefined>(undefined);
  const [flash, setFlash] = useState<string | null>(null);
  // By `${recordId}:${column}`, with the value to try again.
  const [unsaved, setUnsaved] = useState<ReadonlyMap<string, unknown>>(EMPTY_UNSAVED);
  // The cell range runs from `anchor` to the active cell (shift-click, shift+arrows).
  const [anchor, setAnchor] = useState<Held | null>(null);
  // The board changed under the active cell: the keys go on from where its record now stands. A range whose ends moved is
  // let go rather than reach over other records, and an edit of a record that has left the view ends.
  useLayoutEffect(() => {
    if (anchor && (heldRow !== held.row || holdRef.current(anchor).key !== anchor.key)) setAnchor(null);
    if (!navCount || held.key === null || (follows && heldRow === held.row)) return;
    const row = Math.min(heldRow, navCount - 1);
    at.current = { ...at.current, row: Math.max(0, at.current.row + row - held.row) };
    if (!follows) setEditing(false);
    setPos({ row, col: held.col });
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps
  const rect = anchor ? { r0: Math.min(anchor.row, pos.row), r1: Math.max(anchor.row, pos.row), c0: Math.min(anchor.col, pos.col), c1: Math.max(anchor.col, pos.col) } : null;
  const posRef = useRef(pos);
  posRef.current = pos;
  // Top-level rows in table order (shift-click ranges), and each one's section.
  const order = useMemo(() => items.flatMap((it) => (it.kind === "row" ? [it.row.id] : [])), [items]);
  const tintCache = useMemo(() => new WeakMap<RecordRow, Tints | null>(), [props.tints]); // eslint-disable-line react-hooks/exhaustive-deps
  const tintOf = (r: RecordRow): Tints | null => {
    if (!props.tints) return null;
    let t = tintCache.get(r);
    if (t === undefined) { t = props.tints(r); tintCache.set(r, t); }
    return t;
  };
  const currentItem = items[navItems[pos.row] ?? -1];
  const current = currentItem && (currentItem.kind === "row" || currentItem.kind === "child") ? currentItem : undefined;
  const currentCol = cols[pos.col];
  const editableCol = (c: Column | undefined) => canEdit && !!c && (c.key === "title" || (!!c.field && isInlineEditable(c.field))
    || (!!c.field && isLinkField(c.field) && !!props.linkApi && !c.field.archivedAt && !c.field.conversionId));
  const editable = (c: Column | undefined) => current?.kind === "row" && editableCol(c);
  // Which columns this person can change, for the cells' hover affordance (one array, so rows stay memoised).
  const editableCols = useMemo(() => cols.map((c) => editableCol(c)), [cols, canEdit, props.linkApi]); // eslint-disable-line react-hooks/exhaustive-deps
  function press(p: Pos, target?: HTMLElement, typed?: string) {
    const it = items[navItems[p.row] ?? -1];
    const c = cols[p.col];
    if (!it || (it.kind !== "row" && it.kind !== "child") || !c) return;
    if (it.kind !== "row" || !editableCol(c)) { if (c.key === "title" && !typed) onOpen(it.row.id); return; }
    // On a touch screen a tap on the name opens the item (it renames in the card's header); with a pointer and a
    // keyboard, a press renames it where it stands.
    if (c.key === "title" && !typed && target && coarsePointer()) { onOpen(it.row.id); return; }
    const f = c.field;
    const v = it.row.values[c.key] ?? null;
    if (f?.type === "vote") {
      const me = props.people.find((person) => person.me)?.id;
      const votes = Array.isArray(v) ? v : [];
      if (me && !typed) quickCommit(it.row.id, c.key, votes.includes(me) ? votes.filter((id) => id !== me) : [...votes, me]);
      return;
    }
    if (f?.type === "checkbox") { if (!typed) quickCommit(it.row.id, c.key, v !== true); return; }
    const star = target?.closest<HTMLElement>("[data-star]");
    if (f?.type === "rating" && star) { const n = Number(star.dataset.star); quickCommit(it.row.id, c.key, n === v ? null : n); return; }
    const gone = target?.closest<HTMLElement>("[data-remove]")?.dataset.remove;
    if (gone && f?.type === "person") { quickCommit(it.row.id, c.key, null); return; }
    if (gone && f?.type === "people") { quickCommit(it.row.id, c.key, ((v as string[] | null) ?? []).filter((x) => x !== gone)); return; }
    started.current = { row: it.row, column: c.key };
    setPos(p);
    setSeed(typed);
    setEditing(true);
  }
  /** A change made by the press itself (no editor): saved, flashed, and the grid keeps its focus. */
  function quickCommit(id: Id, column: string, value: unknown) {
    actions.commit(id, column, value);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (editing || !current || e.target !== e.currentTarget) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape" && (anchor || (sel && sel.count > 0))) { e.preventDefault(); setAnchor(null); sel?.clear(); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "a" && sel) { e.preventDefault(); if (sel.viewState !== "all") sel.toggleAll(); return; }
    if (e.key === " " && sel && current.kind === "row" && (e.shiftKey || pos.col === 0)) { e.preventDefault(); sel.toggle(current.row.id, order, false); return; }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "d") { e.preventDefault(); fillDown(); return; }
    if ((e.key === "Delete" || e.key === "Backspace") && !mod) { e.preventDefault(); clearCells("clear"); return; }
    if (e.altKey && e.shiftKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown") && current.kind === "row" && props.onPlace && canEdit) {
      e.preventDefault();
      stepRow(current.row, current.sk ?? "", e.key === "ArrowUp" ? "up" : "down");
      return;
    }
    // A move that isn't down past the loaded rows starts on a loaded one.
    const here = { ...at.current, row: Math.min(at.current.row, navCount - 1) };
    if (e.shiftKey && !mod && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      const page0 = Math.max(1, Math.floor((scrollRef.current?.clientHeight || initialRect?.height || 600) / ROW_HEIGHT) - 2);
      const to = nextCell(here, e, { rows: navCount, cols: cols.length, page: page0 });
      if (!to) return;
      e.preventDefault();
      const target = items[navItems[to.row] ?? -1];
      if (sel && sel.count > 0 && (e.key === "ArrowUp" || e.key === "ArrowDown") && target?.kind === "row") {
        if (!sel.has(target.row.id, target.sk)) sel.toggle(target.row.id, order, false);
      } else setAnchor((a) => a ?? holdAt(here));
      at.current = to;
      setPos(to);
      virtualizer.scrollToIndex(navItems[to.row] ?? 0, { align: "auto" });
      revealCol(to.col);
      return;
    }
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      if (!e.shiftKey && editable(currentCol)) press(pos);
      else onOpen(current.row.id);
      return;
    }
    if (e.key === " " && !e.shiftKey && !mod && currentCol && (currentCol.field?.type === "checkbox" || currentCol.field?.type === "vote") && editable(currentCol)) { e.preventDefault(); press(pos); return; }
    // A typed character starts the edit with it, as a spreadsheet does. "/", "?" and "[" stay the suite's keys.
    if (e.key.length === 1 && e.key !== " " && !mod && !e.altKey && !"/?[".includes(e.key) && editable(currentCol)
      && currentCol?.field?.type !== "checkbox" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      press(pos, undefined, e.key);
      return;
    }
    // Alt+→ / Alt+← open and close a record's sub-items: the keyboard path to what the chevron does.
    if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowLeft") && current.kind === "row") {
      e.preventDefault();
      const open = expanded.has(current.row.id);
      if ((e.key === "ArrowRight") !== open && (open || (props.childCounts?.[current.row.id] ?? 0) > 0 || (props.onAddChild && canEdit))) toggleChildren(current.row);
      return;
    }
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight || initialRect?.height || 600) / ROW_HEIGHT) - 2);
    const down = e.key === "ArrowDown" ? 1 : e.key === "PageDown" ? page : 0;
    const from = down ? at.current : here;
    const next = nextCell(from, e, { rows: navCount, cols: cols.length, page });
    if (!next) return;
    e.preventDefault();
    setAnchor(null);
    at.current = hasMore && down && from.row + down > next.row ? { ...next, row: from.row + down } : next;
    setPos(next);
    virtualizer.scrollToIndex(navItems[next.row] ?? 0, { align: "auto" });
    revealCol(next.col, e.key === "Home");
  }

  useEffect(() => {
    const to = at.current.row;
    if (to <= pos.row) return;
    const row = Math.min(navCount - 1, to);
    // No more rows are coming: the keys stop on the last one.
    if (!hasMore) at.current = { ...at.current, row };
    if (row === pos.row) return;
    setPos((p) => ({ ...p, row }));
    virtualizer.scrollToIndex(navItems[row] ?? 0, { align: "auto" });
    // Only when rows land: pos and the rest are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navCount]);

  // The clipboard's formats load when the grid first takes focus, because a copy must answer synchronously.
  const clip = useRef<typeof import("@/lib/ui/clipboard") | null>(null);
  const loadClip = () => { if (!clip.current) void import("@/lib/ui/clipboard").then((m) => { clip.current = m; }); };
  const area = () => rect ?? { r0: pos.row, r1: pos.row, c0: pos.col, c1: pos.col };
  /** Rows (any kind) in nav rows r0..r1, with the definitions each is drawn with. */
  const navRows = (r0: number, r1: number) => {
    const out: Array<{ row: RecordRow; defs: ObjectTypeDef; top: boolean; sk?: string }> = [];
    for (let n = r0; n <= r1; n++) {
      const it = items[navItems[n] ?? -1];
      if (it?.kind === "row") out.push({ row: it.row, defs, top: true, sk: it.sk });
      else if (it?.kind === "child") out.push({ row: it.row, defs: it.defs, top: false, sk: it.sk });
    }
    return out;
  };
  const textGrid = (r0: number, r1: number, c0: number, c1: number) =>
    navRows(r0, r1).map(({ row, defs: d }) => cols.slice(c0, c1 + 1).map((c) => {
      const f = c.field ? d.fields.find((x) => x.key === c.field!.key && x.type === c.field!.type) ?? null : null;
      return c.field && !f ? "" : clip.current!.cellText(d, c.key, f, row, people, teams);
    }));
  const ask = (req: Omit<CellsRequest, "dropped"> & { dropped?: number }) => {
    if (!props.onCells || !canEdit) return;
    props.onCells({ dropped: 0, ...req });
  };
  function fillDown() {
    if (!clip.current) return;
    const a = area();
    if (a.r1 <= a.r0) return;
    const rs = navRows(a.r0, a.r1).filter((x) => x.top);
    if (rs.length < 2) return;
    const top = textGrid(a.r0, a.r0, a.c0, a.c1)[0] ?? [];
    ask({ kind: "fill", recordIds: rs.slice(1).map((x) => x.row.id), columns: cols.slice(a.c0, a.c1 + 1).map((c) => c.key), grid: rs.slice(1).map(() => top) });
  }
  function clearCells(kind: "clear" | "cut") {
    const a = area();
    const rs = navRows(a.r0, a.r1).filter((x) => x.top);
    if (!rs.length) return;
    const columns = cols.slice(a.c0, a.c1 + 1).map((c) => c.key);
    ask({ kind, recordIds: rs.map((x) => x.row.id), columns, grid: rs.map(() => columns.map(() => "")) });
  }
  function onCopy(e: React.ClipboardEvent<HTMLDivElement>) {
    if (editing || e.target !== e.currentTarget || !current || !clip.current) return;
    const a = area();
    const grid = textGrid(a.r0, a.r1, a.c0, a.c1);
    e.clipboardData.setData("text/plain", clip.current.toTsv(grid));
    e.clipboardData.setData("text/html", clip.current.toHtmlTable(grid));
    e.preventDefault();
  }
  function onCut(e: React.ClipboardEvent<HTMLDivElement>) {
    // A cut is a copy, then a clear; until the clipboard's formats have loaded there is no copy, so no clear.
    if (editing || e.target !== e.currentTarget || !current || !clip.current) return;
    onCopy(e);
    clearCells("cut");
  }
  function onPaste(e: React.ClipboardEvent<HTMLDivElement>) {
    if (editing || e.target !== e.currentTarget || !props.onCells || !canEdit) return;
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    e.preventDefault();
    void import("@/lib/ui/clipboard").then((m) => pasteGrid((html && typeof DOMParser !== "undefined" ? m.parseHtmlTable(html, new DOMParser()) : null) ?? m.parseTsv(text)));
  }
  function pasteGrid(parsed: string[][]) {
    let grid = parsed;
    if (!grid.length) return;
    const a = area();
    const start = items[navItems[a.r0] ?? -1];
    if (!start || start.kind !== "row") return;
    // One value over a range fills the range, as a spreadsheet does.
    if (grid.length === 1 && grid[0]!.length === 1 && rect) grid = navRows(a.r0, a.r1).filter((x) => x.top).map(() => cols.slice(a.c0, a.c1 + 1).map(() => grid[0]![0]!));
    // The target rows: from the anchor row down, top-level rows of its own section.
    const targets: Id[] = [];
    for (let i = navItems[a.r0]!; i < items.length && targets.length < grid.length; i++) {
      const it = items[i]!;
      if (it.kind === "group" || it.kind === "gap" || it.kind === "tail") break;
      if (it.kind === "row") targets.push(it.row.id);
    }
    const section = grouped ? sections!.find((x) => skOf(x.key) === start.sk) : undefined;
    const more = grouped ? !!section && (!section.loaded || !!section.nextCursor) : hasMore;
    const extra = grid.length - targets.length;
    const dropped = extra > 0 && more ? extra : 0;
    const width = Math.min(cols.length - a.c0, Math.max(...grid.map((r) => r.length)));
    ask({
      kind: "paste", recordIds: targets, columns: cols.slice(a.c0, a.c0 + width).map((c) => c.key),
      grid: grid.slice(0, grid.length - dropped).map((r) => r.slice(0, width)), dropped,
      ...(section ? { group: { key: section.key } } : {}),
    });
  }

  const stopEditing = () => { setEditing(false); setSeed(undefined); requestAnimationFrame(() => scrollRef.current?.focus()); };
  // A double-click opens the record, but not over a cell its first click put into editing.
  const openUnlessEditing = (e: React.MouseEvent, id: Id) => { if (!(e.target as HTMLElement).closest(".wl-cell[data-editing], .sx-float")) onOpen(id); };
  const grouped = !!(groupBy && sections);

  // Every column has a px width (a drag in progress, else the view's, else its kind's default), and only the
  // columns near the viewport are rendered.
  const [live, setLive] = useState<Record<string, number>>({});
  const [hx, setHx] = useState({ left: 0, width: (initialRect ?? SSR_RECT).width });
  // On a phone the pinned ID and title leave room for the first columns (a status, an owner) beside the name,
  // instead of filling the screen; scrolling sideways shows the rest.
  const narrow = hx.width < 600;
  const titleAt = cols.findIndex((c) => c.key === "title");
  const pinCount = titleAt >= 0 && titleAt <= 1 ? titleAt + 1 : 0;
  const pad = grouped ? GROUP_PAD : 0;
  const widthOf = useCallback((c: Column) => {
    const base = (x: Column) => live[x.key] ?? props.widths?.[x.key] ?? defaultWidth(x.key, x.field);
    // The ID keeps its own width, because at 60 px a five-digit ID is cut with no ellipsis; the title gives up
    // what that costs, down to 120.
    const ids = cols.slice(0, pinCount).reduce((n, x) => (x.key === "title" ? n : n + base(x)), 0);
    const pinned = (x: Column) => (x.key !== "title" ? base(x)
      : Math.min(base(x), Math.max(150, Math.round(hx.width * 0.42)), Math.max(120, hx.width - pad - selW - ids - NARROW_MIN)));
    if (!narrow) return base(c);
    if (c.key === "title" || c.key === "number") return pinned(c);
    // Every other column fits in the room the pinned title leaves, so scrolling sideways shows each one whole, its
    // editor too.
    const room = hx.width - pad - selW - cols.slice(0, pinCount).reduce((n, x) => (x.key === "title" ? n + pinned(x) : n), 0);
    return Math.min(base(c), Math.max(NARROW_MIN, room));
  }, [live, props.widths, narrow, hx.width, cols, pinCount, pad, selW]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let frame = 0;
    // Only a move the overscan can't cover re-renders the rows, since first paint is budgeted. Below 600 px every
    // column's width follows the box's (widthOf), so there any change counts.
    const update = (left: number, width: number) =>
      setHx((h) => (Math.abs(h.left - left) < 200 && Math.abs(h.width - (width || h.width)) < (Math.min(h.width, width || h.width) < 600 ? 1 : 200) ? h : { left, width: width || h.width }));
    const read = () => { frame = 0; update(el.scrollLeft, el.clientWidth); };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(read); };
    el.addEventListener("scroll", onScroll, { passive: true });
    // Takes the width the observer already measured: reading clientWidth/scrollLeft right after mount forced a
    // layout of the whole grid during first paint.
    let left = 0;
    // Pinned cells become sticky only once the grid has scrolled sideways (sechura-configure.css).
    const onScrollLeft = () => { left = el.scrollLeft; el.toggleAttribute("data-hscroll", left > 0); };
    el.addEventListener("scroll", onScrollLeft, { passive: true });
    // The observer's call comes after layout, so the scroll position is read there for free, for a grid scrolled
    // sideways before it hydrated.
    const ro = typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
        const r = entries.at(-1);
        if (!r) return;
        setHeaderHeight(headH());
        onScrollLeft();
        update(left, Math.round(r.contentRect.width));
      })
      : null;
    ro?.observe(el);
    return () => { el.removeEventListener("scroll", onScroll); el.removeEventListener("scroll", onScrollLeft); ro?.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, []);
  const layout = useMemo(() => {
    const widths = cols.map(widthOf);
    const pins: number[] = [];
    let x = pad + selW, titleX = x;
    // On a phone the title slides over the ID and takes its place: the two together held most of the screen.
    for (let i = 0; i < pinCount; i++) { if (i === titleAt) titleX = x; pins.push(narrow ? pad + selW : x); x += widths[i]!; }
    const pinnedW = x - pad;
    const starts: number[] = [];
    let freeW = 0;
    for (let i = pinCount; i < cols.length; i++) { starts.push(freeW); freeW += widths[i]!; }
    const from = hx.left - OVERSCAN_PX, to = hx.left + Math.max(0, hx.width - pinnedW) + OVERSCAN_PX;
    let i0 = 0, i1 = starts.length - 1;
    while (i0 < starts.length - 1 && starts[i0]! + widths[pinCount + i0]! < from) i0++;
    while (i1 > i0 && starts[i1]! > to) i1--;
    const lw = starts.length ? starts[i0]! : 0;
    const rw = starts.length ? freeW - (starts[i1]! + widths[pinCount + i1]!) : 0;
    // Spacers only where columns are left out (most boards draw every column and need none).
    const slots: Slot[] = [
      ...cols.slice(0, pinCount).map((col, ci) => ({ col, ci, pin: pins[ci]! })),
      ...(lw > 0 ? [{ spacer: "l" as const }] : []),
      ...(starts.length ? cols.slice(pinCount + i0, pinCount + i1 + 1).map((col, j) => ({ col, ci: pinCount + i0 + j })) : []),
      ...(rw > 0 ? [{ spacer: "r" as const }] : []),
    ];
    const tail = props.headerTail ? TAIL_PX : 0;
    const template = [...(selW ? [selW] : []), ...widths.slice(0, pinCount), ...(lw > 0 ? [lw] : []), ...widths.slice(pinCount + i0, starts.length ? pinCount + i1 + 1 : pinCount), ...(rw > 0 ? [rw] : [])]
      .map((w) => `${w}px`).join(" ") + (tail ? ` ${tail}px` : "");
    // Where the title column starts, for the sub-items' add row; it sticks where the title does.
    if (titleAt >= pinCount) titleX = pad + pinnedW + (starts[titleAt - pinCount] ?? 0);
    return { slots, slotsKey: slots.map((x) => ("spacer" in x ? x.spacer : `${x.col.key}:${x.pin ?? ""}`)).join("|"), template, total: pad + pinnedW + freeW + tail, pinnedW, starts, widths, titleX, titlePin: pins[titleAt] };
  }, [cols, widthOf, pinCount, pad, selW, hx, narrow, props.headerTail, titleAt]);
  // The rows re-render only when WHICH columns are drawn changes (scrolling past one), not on every
  // pixel of a resize: widths live in the grid template (a CSS variable), not in the rows' props.
  const slotsRef = useRef<{ key: string; slots: Slot[] }>({ key: "", slots: [] });
  if (slotsRef.current.key !== layout.slotsKey || slotsRef.current.slots.some((x, i) => "col" in x && (layout.slots[i] as typeof x).col !== x.col)) {
    slotsRef.current = { key: layout.slotsKey, slots: layout.slots };
  }
  const slots = slotsRef.current.slots;
  // Every keyboard move brings the cell into view, not only a change of column, and Home goes back to the start
  // of the row.
  const revealCol = (col: number, toStart = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (col < pinCount) { if (toStart && el.scrollLeft > 0) el.scrollLeft = 0; return; }
    const start = layout.starts[col - pinCount];
    const w = layout.widths[col];
    if (start === undefined || w === undefined) return;
    const viewW = el.clientWidth - layout.pinnedW - pad;
    if (start < el.scrollLeft) el.scrollLeft = start;
    else if (start + w > el.scrollLeft + viewW) el.scrollLeft = start + w - viewW;
  };
  useEffect(() => { revealCol(pos.col); }, [pos.col]); // eslint-disable-line react-hooks/exhaustive-deps

  const startResize = useCallback((c: Column, e: ReactPointerEvent) => {
    if (!props.onResize) return;
    const x0 = e.clientX, w0 = widthOf(c);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture?.(e.pointerId);
    let w = w0;
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.max(60, Math.min(800, w0 + ev.clientX - x0)));
      setLive((l) => ({ ...l, [c.key]: w }));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (w !== w0) props.onResize?.(c.key, w, true);
      setLive((l) => { const n = { ...l }; delete n[c.key]; return w !== w0 ? { ...n, [c.key]: w } : n; });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }, [props, widthOf]);
  // A width the server now holds replaces the one kept from the drag.
  const widthsSig = JSON.stringify(props.widths ?? {});
  // (A functional update that keeps the same object on mount: a second render there is paint time.)
  useEffect(() => { setLive((l) => (Object.keys(l).length ? {} : l)); }, [widthsSig]);
  // Nothing is registered per row when the board paints: a grip or a header arms its drag as the pointer reaches
  // it, and the grid itself is the one drop target.
  const token = useMemo(() => Math.random().toString(36).slice(2), []);
  /** What the last press landed on: a drag never starts from a field, a menu, the resize edge or a checkbox. */
  const pressed = useRef<Element | null>(null);
  wireRef.current = () => wire();
  useEffect(() => {
    const down = (e: PointerEvent) => { pressed.current = e.target as Element; };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, []);
  const active = useRef(false);
  const armed = useRef(new Map<Element, () => void>());
  const disarm = (el: Element) => { armed.current.get(el)?.(); armed.current.delete(el); };
  /**
   * Registers `el`'s drag once; it's let go when the pointer leaves `from` (the grip, for a row: the row itself is
   * draggable only while the pointer is on it) without a drag having started, or when its drag ends.
   */
  const arm = (el: HTMLElement, register: () => () => void, from: HTMLElement = el) => {
    if (armed.current.has(el)) return;
    const off = register();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Not while the pointer is back on it: a grip is small, and leaving it for a moment must not lose the next press.
    const leave = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { if (!active.current && !from.matches(":hover")) disarm(el); }, 400); };
    from.addEventListener("pointerleave", leave);
    armed.current.set(el, () => { off(); from.removeEventListener("pointerleave", leave); if (timer) clearTimeout(timer); });
  };
  useEffect(() => () => { for (const off of armed.current.values()) off(); armed.current.clear(); }, []);
  const blocked = () => !!pressed.current?.closest(NO_DRAG);
  // The drag library loads once the board has painted and the page is idle (or as a pointer first reaches a grip or a
  // header, if that's sooner): the 10k board's first paint carries none of it.
  const wiring = useRef<Wiring | null>(null);
  const unwire = useRef<(() => void) | null>(null);
  /** What the pointer reached before the library had loaded: armed as soon as it has. */
  const waiting = useRef<(() => void) | null>(null);
  const wire = () => {
    if (unwire.current) return;
    let cancelled = false;
    unwire.current = () => { cancelled = true; };
    void import("@/components/dnd/table-wiring").then((w) => {
      const el = scrollRef.current;
      if (cancelled || !el) return;
      wiring.current = w;
      waiting.current?.();
      waiting.current = null;
      const mine = (d: DragData) => d.grid === token;
      // A drag that begins near the grid's edge doesn't scroll it until the pointer moves: holding still is not asking to scroll.
      let from: Input | null = null;
      const moved = (input: Input) => !!from && Math.hypot(input.clientX - from.clientX, input.clientY - from.clientY) > 24;
      // Only near the grid's real edges (the drag grammar's EDGE), and its top edge is under the sticky header.
      unwire.current = w.combine(
        w.scrollWhileDragging(el, DRAG_KINDS, (k) => (k === "sx-col" ? "horizontal" : k === "sx-group" ? "vertical" : "all"), moved, headH),
        w.dropTargetForElements({
          element: el,
          canDrop: ({ source }) => mine(source.data),
          getData: () => ({ kind: "sx-grid", grid: token }),
          onDragEnter: ({ source, location }) => dnd.current.over(source.data, location.current.input),
          onDrag: ({ source, location }) => dnd.current.over(source.data, location.current.input),
          onDragLeave: ({ source }) => dnd.current.leave(source.data),
        }),
        w.monitorForElements({
          canMonitor: ({ source }) => mine(source.data),
          onDragStart: ({ location }) => { active.current = true; from = location.initial.input; },
          onDrop: ({ source, location }) => { active.current = false; from = null; disarm(source.element); dnd.current.drop(source.data, location); },
        }),
      );
    });
  };
  useEffect(() => {
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(wire, { timeout: 2500 }) : window.setTimeout(wire, 800);
    return () => {
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); else window.clearTimeout(idle);
      unwire.current?.(); unwire.current = null; wiring.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const armRow = (row: RecordRow, grip: HTMLElement) => {
    const el = grip.closest<HTMLElement>("[role='row']");
    const w = wiring.current;
    if (!w) { waiting.current = () => { if (grip.matches(":hover")) armRow(row, grip); }; return wire(); }
    if (!el || !(props.onMoveToGroup || props.onPlace)) return;
    arm(el, () => w.draggable({
      element: el, dragHandle: grip,
      getInitialData: () => ({ kind: "sx-row", grid: token, recordId: row.id, sk: el.dataset.sk ?? "" }),
      onGenerateDragPreview: ({ nativeSetDragImage, location }) => w.liftPreview({
        nativeSetDragImage, source: grip, input: location.current.input, tilt: 1.5,
        build: () => rowLift(row, el.dataset.group, statusOf(row)),
      }),
      onDragStart: () => putRow({ row, fromSk: el.dataset.sk ?? "", overSk: null, at: null }),
    }), grip);
  };
  const statusOf = (row: RecordRow): { label: string; colour: string } | null => {
    const f = cols.find((c) => c.field?.type === "status")?.field;
    const st = f ? defs.stages.get(f.id)?.find((x) => x.key === row.values[f.key]) : undefined;
    return st ? { label: st.label, colour: st.colour } : null;
  };
  const armCol = (col: Column, ci: number, el: HTMLElement) => {
    const w = wiring.current;
    if (!w) { waiting.current = () => { if (el.matches(":hover")) armCol(col, ci, el); }; return wire(); }
    if (!props.onReorder || col.key === "title" || ci < pinCount) return;
    arm(el, () => w.draggable({
      element: el,
      canDrag: () => !blocked() && !el.querySelector("input"),
      getInitialData: () => ({ kind: "sx-col", grid: token, key: col.key }),
      onGenerateDragPreview: ({ nativeSetDragImage, location }) => w.liftPreview({
        nativeSetDragImage, source: el, input: location.current.input, build: () => colLift(el, ci, scrollRef.current),
      }),
      onDragStart: () => putCol({ key: col.key, before: null, x: -1, top: 0, height: 0 }),
    }));
  };
  const armGroup = (sk: string, el: HTMLElement) => {
    const w = wiring.current;
    if (!w) { waiting.current = () => { if (el.matches(":hover")) armGroup(sk, el); }; return wire(); }
    if (!props.onReorderGroup || !sections || sections.length < 2 || sk === skOf(null)) return;
    arm(el, () => w.draggable({
      element: el,
      canDrag: () => !blocked() && !el.querySelector("input"),
      getInitialData: () => ({ kind: "sx-group", grid: token, sk }),
      onGenerateDragPreview: ({ nativeSetDragImage, location }) => w.liftPreview({
        nativeSetDragImage, source: el, input: location.current.input,
        build: () => groupLift(lookOf.get(sk)?.label ?? "", el.dataset.group, el.querySelector(".sx-group-count")?.textContent ?? ""),
      }),
      onDragStart: () => {
        const grid = scrollRef.current;
        const order = sections.map((x) => skOf(x.key));
        // Folded, each group is a strip one gap apart: that layout is what the pointer is read against.
        const boxes = new Map(order.map((k, i) => [k, { pos: i * (SIZE.group + SIZE.gap), size: SIZE.group }] as const));
        const grabY = grid ? el.getBoundingClientRect().top - grid.getBoundingClientRect().top : 0;
        // Folded, the grabbed strip is scrolled back under the pointer; where the list is too short for that, space opens above it.
        const lead = Math.max(0, grabY - headH() - order.indexOf(sk) * (SIZE.group + SIZE.gap));
        putGroup({ sk, order, to: order.indexOf(sk), boxes, grabY, lead });
      },
    }));
  };

  // The grid is the drop target for all three; the latest state is read through a ref.
  const dnd = useRef({ over: (_d: DragData, _i: Input) => {}, leave: (_d: DragData) => {}, drop: (_d: DragData, _l: DragLocationHistory) => {} });
  const headH = () => scrollRef.current?.querySelector<HTMLElement>(".wl-grid-head")?.offsetHeight ?? 34;
  /** The section of the line at a viewport y, from the virtual list's own measurements (undefined: a gap, or no line). */
  const groupAt = (clientY: number): string | undefined => {
    const group = scrollRef.current?.querySelector<HTMLElement>("[role='rowgroup']");
    if (!group) return undefined;
    const y = clientY - group.getBoundingClientRect().top;
    const v = virtualizer.getVirtualItems().find((x) => x.start <= y && y < x.end);
    const it = v ? items[v.index] : undefined;
    return it && "sk" in it && it.sk ? it.sk : undefined;
  };
  /**
   * `sk` is "" when ungrouped; `at` is the index among that group's other rows. A row's upper half lands before
   * it, its lower half after; a group's head before its first row, its foot after its last; a sub-item's line
   * after its row.
   */
  const lineAt = (clientY: number, dragged: Id): { sk: string; at: number } | undefined => {
    const group = scrollRef.current?.querySelector<HTMLElement>("[role='rowgroup']");
    if (!group) return undefined;
    const y = clientY - group.getBoundingClientRect().top;
    const v = virtualizer.getVirtualItems().find((x) => x.start <= y && y < x.end);
    const it = v ? items[v.index] : undefined;
    if (!v || !it || it.kind === "gap" || it.kind === "lead" || it.kind === "tail" || it.kind === "slot") return undefined;
    const sk = it.sk ?? "";
    const all = groupRows.get(sk) ?? [];
    const own = all.findIndex((r) => r.id === dragged);
    const index = (id: Id) => (id === dragged ? own : all.filter((r) => r.id !== dragged).findIndex((r) => r.id === id));
    if (it.kind === "group") return { sk, at: 0 };
    if (it.kind === "more" || it.kind === "add" || it.kind === "summary") return { sk, at: all.length - (own >= 0 ? 1 : 0) };
    if (it.kind === "row") return { sk, at: it.row.id === dragged ? own : index(it.row.id) + (y > v.start + v.size / 2 ? 1 : 0) };
    for (let i = v.index - 1; i >= 0; i--) {
      const above = items[i];
      if (above?.kind === "row") return { sk, at: above.row.id === dragged ? own : index(above.row.id) + 1 };
      if (!above || !(above.kind === "child" || above.kind === "child-add" || above.kind === "child-head" || above.kind === "note")) break;
    }
    return undefined;
  };
  /** Px from the list's top, or null when there is none to draw. */
  const dropY = ((): number | null => {
    if (!ordering || !rowDrag || rowDrag.overSk === null || rowDrag.at === null) return null;
    const sk = rowDrag.overSk;
    const list = (groupRows.get(sk) ?? []).filter((r) => r.id !== rowDrag.row.id);
    const m = virtualizer.measurementsCache;
    const next = list[rowDrag.at];
    if (next) return m[rowAt.get(next.id) ?? -1]?.start ?? null;
    // After the group's last row (and its sub-item lines), or under its head when it shows none.
    let i = list.length ? (rowAt.get(list[list.length - 1]!.id) ?? -2) + 1
      : items.findLastIndex((it) => it.kind === "group" && it.sk === sk) + 1;
    while (items[i] && ["child", "child-add", "child-head", "note"].includes(items[i]!.kind)) i++;
    return i > 0 ? m[i]?.start ?? m[i - 1]?.end ?? null : null;
  })();
  const sortedHint = () => toast("This view is sorted, so its rows follow the sort.", {
    tone: "info", ...(props.onClearSort ? { action: { label: "Clear the sort", onClick: props.onClearSort } } : {}),
  });
  dnd.current = {
    over(data, input) {
      const el = scrollRef.current;
      if (!el) return;
      const rowDrag = rowRef.current, colDrag = colRef.current, groupDrag = groupRef.current;
      if (data.kind === "sx-row" && rowDrag && ordering) {
        const found = lineAt(input.clientY, rowDrag.row.id);
        if (!found) return; // between two groups: it stays where it was
        // Another group takes it only where its field can be set by a move (a grouped field this person may change).
        const hit = found.sk === rowDrag.fromSk || props.onMoveToGroup ? found : null;
        if (!hit) { if (rowDrag.overSk !== null) putRow({ ...rowDrag, overSk: null, at: null }); return; }
        const own = hit.sk === rowDrag.fromSk ? (groupRows.get(hit.sk) ?? []).findIndex((r) => r.id === rowDrag.row.id) : -1;
        const at = own >= 0 && hit.at === own ? null : hit.at;
        if (hit.sk !== rowDrag.overSk || at !== rowDrag.at) putRow({ ...rowDrag, overSk: hit.sk, at });
      } else if (data.kind === "sx-row" && rowDrag) {
        // The group under the pointer, read from the list's own geometry, never by hit-testing: while the grid
        // auto-scrolls its rows take no pointer (data-scrolling), so elementFromPoint finds no row and the drop has no
        // group.
        const sk = groupAt(input.clientY);
        if (sk === undefined) return; // between two groups: it stays over the last one
        const over = sk === rowDrag.fromSk ? null : sk;
        if (over !== rowDrag.overSk) putRow({ ...rowDrag, overSk: over });
      } else if (data.kind === "sx-col" && colDrag) {
        const gr = el.getBoundingClientRect();
        const heads = [...el.querySelectorAll<HTMLElement>(".wl-grid-head [role='columnheader'][data-col]")]
          .filter((h) => cols.findIndex((c) => c.key === h.dataset.col) >= pinCount);
        let before: string | null = null, x = -1;
        for (const h of heads) {
          const r = h.getBoundingClientRect();
          if (input.clientX < r.left + r.width / 2) { before = h.dataset.col!; x = r.left - gr.left + el.scrollLeft; break; }
          x = r.right - gr.left + el.scrollLeft;
        }
        const at = cols.findIndex((c) => c.key === colDrag.key);
        // Before itself, or before the column after it, changes nothing: no line.
        if (before === colDrag.key || before === (cols[at + 1]?.key ?? null)) x = -1;
        if (before !== colDrag.before || x !== colDrag.x) putCol({ ...colDrag, before, x, top: el.scrollTop, height: el.clientHeight });
      } else if (data.kind === "sx-group" && groupDrag && !groupDrag.held) {
        const y = input.clientY - el.getBoundingClientRect().top + el.scrollTop - headH() - groupDrag.lead;
        const to = landingIndex(groupDrag.order, groupDrag.boxes, groupDrag.sk, y);
        if (to !== groupDrag.to) putGroup({ ...groupDrag, to });
      }
    },
    leave(data) {
      const rowDrag = rowRef.current, colDrag = colRef.current, groupDrag = groupRef.current;
      if (data.kind === "sx-row" && rowDrag?.overSk) putRow({ ...rowDrag, overSk: null, at: null });
      if (data.kind === "sx-col" && colDrag && colDrag.x >= 0) putCol({ ...colDrag, x: -1 });
      if (data.kind === "sx-group" && groupDrag && !groupDrag.held) putGroup({ ...groupDrag, to: groupDrag.order.indexOf(groupDrag.sk) });
    },
    drop(data, location) {
      const onGrid = location.current.dropTargets.some((t) => t.data.grid === token);
      // Decide from where the pointer is now: a quick drag can end before any onDrag saw it (the library starts a
      // drag on the frame after it begins, and a flick's dragovers can all come before that).
      if (onGrid) dnd.current.over(data, location.current.input);
      if (data.kind === "sx-row") {
        const d = rowRef.current;
        putRow(null);
        if (d && onGrid && ordering) {
          if (d.overSk === null || d.at === null) return;
          const target = d.overSk === d.fromSk ? undefined : sections?.find((x) => skOf(x.key) === d.overSk);
          if (d.overSk !== d.fromSk && !target) return;
          const place = placeAt((groupRows.get(d.overSk) ?? []).filter((r) => r.id !== d.row.id), d.at);
          if (place) putPlace(d.row, d.fromSk, d.overSk, place, target?.key);
          else if (target) moveRow(d.row, d.fromSk, d.overSk, target.key); // a group with no rows shown: its field alone
          return;
        }
        const target = d?.overSk ? sections?.find((x) => skOf(x.key) === d.overSk) : undefined;
        // Under a sort, a row let go in its own group (or anywhere, ungrouped) can't go by hand: say why.
        if (d && onGrid && !target && props.sorted && props.onPlace && (!grouped || groupAt(location.current.input.clientY) === d.fromSk)) sortedHint();
        if (!d || !onGrid || !target) return;
        moveRow(d.row, d.fromSk, d.overSk!, target.key);
      } else if (data.kind === "sx-col") {
        const d = colRef.current;
        putCol(null);
        if (!d || !onGrid || d.x < 0) return;
        props.onReorder?.(d.key, d.before);
        settleCol(d.key);
      } else if (data.kind === "sx-group") {
        const d = groupRef.current;
        const from = d ? d.order.indexOf(d.sk) : -1;
        if (!d || !onGrid || d.to === from || !sections) return putGroup(null);
        const next = movedOrder(d.order, d.sk, d.to);
        const keyOf = (sk: string) => sections.find((x) => skOf(x.key) === sk)?.key;
        // The new order holds until the board re-reads it; if it doesn't come (refused, or only proposed), it all goes back.
        putGroup({ ...d, held: true });
        settleGroup(d.sk);
        // `false` (refused, or only proposed to the owner) puts the groups back at once; else they wait for the board.
        const release = () => { if (groupRef.current?.held) putGroup(null); };
        const wait = setTimeout(release, 4000);
        void Promise.resolve(props.onReorderGroup?.(keyOf(d.sk), next[d.to + 1] === undefined ? null : keyOf(next[d.to + 1]!)))
          .then((ok) => { if (ok === false) { clearTimeout(wait); release(); } }, () => { clearTimeout(wait); release(); });
      }
    },
  };

  const moveRowTo = (row: RecordRow, key: unknown) => {
    // A row just dropped elsewhere moves on from where it is drawn, not from where the board last read it.
    const pending = moves.get(row.id)?.to;
    const from = pending ?? (() => { const s = sections?.find((x) => x.rows.some((r) => r.id === row.id)); return s ? skOf(s.key) : undefined; })();
    if (from === undefined) return void props.onMoveToGroup?.(row.id, key);
    if (from === skOf(key)) return;
    // Moved without a spot, it goes to the top of that group.
    if (ordering) putPlace(row, from, skOf(key), { to: "top" }, key);
    else moveRow(row, from, skOf(key), key);
  };
  function putPlace(row: RecordRow, from: string, to: string, place: Place, key?: unknown) {
    setMoves((m) => new Map(m).set(row.id, { row, from, to, place }));
    settleRow(row.id);
    const drop = () => setMoves((m) => { if (m.get(row.id)?.place !== place) return m; const n = new Map(m); n.delete(row.id); return n; });
    const back = () => { drop(); settleRow(row.id); };
    void Promise.resolve(props.onPlace?.(row.id, place, from === to ? undefined : key))
      // Held until the rows on screen show it there (the effect below); if they never do, the board's own order wins.
      .then((ok) => { if (ok === false) back(); else setTimeout(drop, 4000); }, back);
  }
  const stepRow = (row: RecordRow, sk: string, how: "up" | "down" | "top" | "bottom") => {
    if (!props.onPlace) return;
    if (!ordering) return void sortedHint();
    // The last row shown of a group (or a board) with more to load goes below the next one: that page loads first,
    // and the step is taken once it is drawn (the effect below).
    if (how === "down" && (groupRows.get(sk) ?? []).at(-1)?.id === row.id && moreIn(sk)) {
      stepAfterLoad.current = { row, sk, at: Date.now() };
      if (sk === "") onLoadMore();
      else props.onSectionMore?.(sections?.find((x) => skOf(x.key) === sk)?.key);
      return;
    }
    const place = how === "top" || how === "bottom" ? { to: how } : stepPlace(groupRows.get(sk) ?? [], row.id, how === "up" ? -1 : 1);
    if (!place) return;
    following.current = row.id;
    putPlace(row, sk, sk, place);
  };
  const stepAfterLoad = useRef<{ row: RecordRow; sk: string; at: number } | null>(null);
  useEffect(() => {
    const w = stepAfterLoad.current;
    if (!w) return;
    const list = groupRows.get(w.sk) ?? [];
    const i = list.findIndex((r) => r.id === w.row.id);
    // Still loading (or the page brought nothing after it): wait, for a while.
    if (i < 0 || i === list.length - 1) { if (Date.now() - w.at > 15_000) stepAfterLoad.current = null; return; }
    stepAfterLoad.current = null;
    following.current = w.row.id;
    putPlace(w.row, w.sk, w.sk, { after: list[i + 1]!.id });
  }, [groupRows]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Whether a group (or the ungrouped board, "") has rows past those loaded. */
  const moreIn = (sk: string) => (sk === "" ? hasMore : !!sections?.some((s) => skOf(s.key) === sk && (!s.loaded || !!s.nextCursor)));
  const rowOrder = (row: RecordRow, sk: string): { up: boolean; down: boolean; bottom: boolean } | "sorted" | null => {
    if (!props.onPlace || !canEdit) return null;
    if (props.sorted) return "sorted";
    const list = groupRows.get(sk) ?? [];
    const i = list.findIndex((r) => r.id === row.id);
    const more = moreIn(sk);
    return { up: i > 0, down: i >= 0 && (i < list.length - 1 || more), bottom: i >= 0 && (i < list.length - 1 || more) };
  };
  useEffect(() => {
    const done = [...moves].filter(([id, m]) => m.place && holds(m.to === "" && !sections ? rows : sections?.find((x) => skOf(x.key) === m.to)?.rows ?? [], id, m.place)).map(([id]) => id);
    if (done.length) setMoves((m) => { const n = new Map(m); for (const id of done) n.delete(id); return n; });
  }, [sections, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The row a step moved: the active cell follows it to its new line. */
  const following = useRef<Id | null>(null);
  useEffect(() => {
    const id = following.current;
    if (!id) return;
    const nav = navItems.findIndex((i) => { const it = items[i]; return it?.kind === "row" && it.row.id === id; });
    following.current = null;
    if (nav < 0) return;
    at.current = { ...at.current, row: nav };
    setPos((p) => ({ ...p, row: nav }));
    virtualizer.scrollToIndex(navItems[nav] ?? 0, { align: "auto" });
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps
  function moveRow(row: RecordRow, from: string, to: string, key: unknown) {
    setMoves((m) => new Map(m).set(row.id, { row, from, to }));
    settleRow(row.id);
    const back = () => { setMoves((m) => { if (!m.has(row.id)) return m; const n = new Map(m); n.delete(row.id); return n; }); settleRow(row.id); };
    void Promise.resolve(props.onMoveToGroup?.(row.id, key)).then((ok) => { if (ok === false) back(); }, back);
  }
  // A moved row's own group no longer holding it means the board has re-read it in its new place.
  useEffect(() => {
    if (!moves.size || !sections) return;
    const done = [...moves].filter(([id, m]) => !sections.find((x) => skOf(x.key) === m.from)?.rows.some((r) => r.id === id)).map(([id]) => id);
    if (done.length) setMoves((m) => { const n = new Map(m); for (const id of done) n.delete(id); return n; });
  }, [sections]); // eslint-disable-line react-hooks/exhaustive-deps
  // A held group order gives way as soon as the board's own sections stand in it.
  useEffect(() => {
    if (!groupDrag?.held || !sections) return;
    const want = movedOrder(groupDrag.order, groupDrag.sk, groupDrag.to);
    if (sections.map((x) => skOf(x.key)).join("|") === want.join("|")) putGroup(null);
  }, [sections]); // eslint-disable-line react-hooks/exhaustive-deps
  // Folding every group under a dragged header keeps that header where the pointer holds it; unfolding brings it back into view.
  const lastGroupDrag = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (groupDrag && lastGroupDrag.current !== groupDrag.sk) {
      lastGroupDrag.current = groupDrag.sk;
      const i = groupDrag.order.indexOf(groupDrag.sk);
      el.scrollTop = Math.max(0, groupDrag.lead + i * (SIZE.group + SIZE.gap) + headH() - groupDrag.grabY);
      // Once the list has redrawn folded (it re-measures after this), put the strip exactly where it was grabbed, read
      // from its own place in the list (its transform), not its box, which is still sliding there.
      const grabY = groupDrag.grabY;
      const settleScroll = () => {
        const row = el.querySelector<HTMLElement>(".sx-group-row[data-dragging]");
        const top = row ? Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)?.[1]) : NaN;
        const group = row?.parentElement;
        if (!group || Number.isNaN(top)) return;
        el.scrollTop = Math.max(0, top + group.offsetTop - grabY);
      };
      requestAnimationFrame(() => { settleScroll(); requestAnimationFrame(settleScroll); });
    } else if (!groupDrag && lastGroupDrag.current) {
      const sk = lastGroupDrag.current;
      lastGroupDrag.current = null;
      const idx = items.findIndex((it) => it.kind === "group" && it.sk === sk);
      if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "auto" });
    }
  }, [groupDrag]); // eslint-disable-line react-hooks/exhaustive-deps

  const guard = (id: Id, column: string, value: unknown) => {
    const opening = started.current;
    const row = current?.row;
    const field = (r: RecordRow) => column === "title" ? r.title : r.values[column] ?? null;
    if (editing && opening?.column === column && opening.row.id === id && row?.id === id && row.version !== opening.row.version &&
      JSON.stringify(field(opening.row)) !== JSON.stringify(field(row))) {
      setConflict({ row, column, value });
      return;
    }
    return onCommit(id, column, value);
  };
  const latestActions = useRef({ onCommit: guard, onOpen, toggleChildren, stopEditing, armRow, moveRowTo, press, unsaved, targets: props.groupTargets, moveToGroup: props.onMoveToGroup, linkApi: props.linkApi, onRow: props.onRow, rowOrder, stepRow, clearSort: props.onClearSort });
  latestActions.current = { onCommit: guard, onOpen, toggleChildren, stopEditing, armRow, moveRowTo, press, unsaved, targets: props.groupTargets, moveToGroup: props.onMoveToGroup, linkApi: props.linkApi, onRow: props.onRow, rowOrder, stepRow, clearSort: props.onClearSort };
  const actions = useMemo<RowActions>(() => {
    const commit = (id: Id, column: string, value: unknown) => {
      const key = `${id}:${column}`;
      const out = latestActions.current.onCommit(id, column, value);
      setFlash(null);
      requestAnimationFrame(() => setFlash(key)); // a second save of the same cell flashes again
      setUnsaved((m) => { if (!m.has(key)) return m; const n = new Map(m); n.delete(key); return n; });
      latestActions.current.stopEditing();
      // A save that didn't go through stays marked, with the value kept for a retry.
      if (out && typeof (out as Promise<unknown>).then === "function") {
        const fail = () => setUnsaved((m) => new Map(m).set(key, value));
        void (out as Promise<boolean | void>).then((ok) => { if (ok === false) fail(); }, fail);
      }
    };
    return {
      select: (p, extend) => {
        // A shift-click extends the range; the browser's own text selection it started is dropped.
        if (extend) { window.getSelection()?.removeAllRanges(); setAnchor((a) => a ?? holdRef.current(posRef.current)); }
        else setAnchor(null);
        at.current = p;
        setPos(p);
      },
      edit: (p, target) => latestActions.current.press(p, target),
      retry: (id, column) => { const m = latestActions.current.unsaved; const key = `${id}:${column}`; if (m.has(key)) commit(id, column, m.get(key)); },
      commit,
      cancel: () => latestActions.current.stopEditing(),
      open: (id) => latestActions.current.onOpen(id),
      toggle: (r) => latestActions.current.toggleChildren(r),
      arm: (r, grip) => latestActions.current.armRow(r, grip),
      targets: () => latestActions.current.targets ?? [],
      moveTo: (r, key) => latestActions.current.moveRowTo(r, key),
      order: (r, sk) => latestActions.current.rowOrder(r, sk),
      step: (r, sk, how) => latestActions.current.stepRow(r, sk, how),
      clearSort: () => latestActions.current.clearSort?.(),
      linkApi: () => latestActions.current.linkApi,
      row: (r) => latestActions.current.onRow?.(r),
    };
  }, []);
  const canAddChild = !!(props.loadChildren && props.onAddChild && canEdit);
  const failedOf = (id: Id): string | null => {
    if (!props.failedCells?.size) return null;
    const keys = cols.filter((c) => props.failedCells!.has(`${id}:${c.key}`)).map((c) => c.key);
    return keys.length ? keys.join("|") : null;
  };
  const unsavedOf = (id: Id): string | null => {
    if (!unsaved.size) return null;
    const keys = cols.filter((c) => unsaved.has(`${id}:${c.key}`)).map((c) => c.key);
    return keys.length ? keys.join("|") : null;
  };
  const renderCells = (r: RecordRow, nav: number, opts: { child?: ObjectTypeDef; tints?: Tints | null; sk?: string }) => (
    <PartBoundary what={r.displayId} draw={(retry) => (
      <div role="gridcell" className="sx-add-row">{r.displayId} didn&apos;t load.<button type="button" className="sx-add-btn" onClick={(e) => { e.stopPropagation(); retry(); }}>Try again</button></div>
    )}>
    <RowCells row={r} nav={nav} slots={slots} defs={defs} childDefs={opts.child} sub={opts.child ? sub : null} people={people} teams={teams} accounts={props.accounts}
      grip={canEdit && ((!!props.onMoveToGroup && grouped) || !!props.onPlace)} sk={opts.sk ?? ""}
      selectedCol={pos.row === nav ? pos.col : -1} editing={pos.row === nav && editing}
      flashCol={flash?.startsWith(`${r.id}:`) ? flash.slice(r.id.length + 1) : null}
      childCount={props.childCounts?.[r.id] ?? 0} open={expanded.has(r.id)} canAddChild={canAddChild} actions={actions}
      range={rect && nav >= rect.r0 && nav <= rect.r1 ? `${rect.c0}:${rect.c1}` : null} failedCols={opts.child ? null : failedOf(r.id)}
      cellTints={opts.tints?.cells.size ? opts.tints.cells : null}
      editableCols={editableCols} unsavedCols={opts.child ? null : unsavedOf(r.id)} seed={pos.row === nav && editing ? seed : undefined} />
    </PartBoundary>
  );
  const selectCell = (it: Extract<Item, { kind: "row" }>) => (
    <div role="gridcell" className="wl-cell sx-select-cell" data-pin="" style={{ left: pad }}>
      <SelectBox state={sel!.has(it.row.id, it.sk) ? "all" : "none"} label={`Select ${it.row.displayId}`} onToggle={(shift) => sel!.toggle(it.row.id, order, shift)} />
    </div>
  );
  const groupBox = (sk: string, key: unknown, label: string) => {
    if (!sel) return undefined;
    const ids = items.flatMap((it) => (it.kind === "row" && it.sk === sk ? [it.row.id] : []));
    return <SelectBox state={sel.groupState(sk, ids)} label={`Select every record in ${label}`} onToggle={() => sel.toggleGroup(sk, key, ids)} />;
  };

  return (<>
    {conflict && <ChangedField conflict={conflict} people={people} take={() => setConflict(null)}
      keep={() => { setConflict(null); actions.commit(conflict.row.id, conflict.column, conflict.value); }} />}
    <div
      ref={scrollRef}
      className="wl-grid"
      data-grouped={grouped || undefined}
      role="grid"
      aria-label="Records"
      aria-rowcount={ariaRows.count + (grouped ? 0 : Math.max(0, (props.total ?? rows.length) - rows.length))}
      aria-colcount={cols.length}
      aria-activedescendant={current && !editing ? `wl-cell-${pos.row}-${pos.col}` : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onCopy={onCopy} onCut={onCut} onPaste={onPaste} onFocus={loadClip}
      aria-multiselectable={sel ? true : undefined}
      data-selecting={sel && sel.count > 0 ? "" : undefined}
      data-dragging={rowDrag || colDrag || groupDrag ? "" : undefined}
      data-reflow={rowDrag || groupDrag || landedRow || landedGroup ? "" : undefined}
      data-col-drag={colDrag ? "" : undefined}
      style={{ ["--wl-cols" as string]: layout.template, ["--sx-view-w" as string]: `${hx.width}px`, ["--sx-title-x" as string]: `${layout.titleX - pad}px`, ["--sx-title-pin" as string]: layout.titlePin === undefined ? "auto" : `${layout.titlePin}px` }}
    >
      <div className="wl-grid-inner" style={{ width: layout.total }}>
        <div role="row" aria-rowindex={1} className="wl-grid-head">
          {sel && (
            <div role="columnheader" className="wl-cell sx-head-cell sx-select-cell" data-pin="" style={{ left: pad }}>
              <SelectBox state={sel.viewState} label="Select every record in this view" onToggle={() => sel.toggleAll()} />
            </div>
          )}
          {layout.slots.map((slot) => ("spacer" in slot ? <div key={slot.spacer} aria-hidden="true" className="sx-col-spacer" /> : (
            <HeaderCell key={slot.col.key} col={slot.col} ci={slot.ci} pin={slot.pin} onAction={props.onColumnAction}
              custom={props.renderHeader?.(slot.col, slot.ci)} resizable={!!props.onResize}
              onResizeStart={(e) => startResize(slot.col, e)} onResetWidth={() => props.onResize?.(slot.col.key, null, true)}
              onArm={props.onReorder && slot.col.key !== "title" && slot.ci >= pinCount ? (el) => armCol(slot.col, slot.ci, el) : undefined}
              dragging={colDrag?.key === slot.col.key} landed={landedCol === slot.col.key} />
          )))}
          {props.headerTail && <div role="columnheader" className="sx-head-tail">{props.headerTail}</div>}
        </div>
        {colDrag && colDrag.x >= 0 && <div className="sx-col-drop" aria-hidden="true" style={{ left: colDrag.x, top: colDrag.top, height: colDrag.height }} />}
        {/* The dragged column stays as a ghost; the one just dropped flashes (one rule, not a prop on every cell). */}
        {(colDrag || landedCol) && <style>{colDrag
          ? `.wl-grid[data-col-drag] .wl-grid-row > .wl-cell[aria-colindex="${cols.findIndex((c) => c.key === colDrag.key) + 1}"] { opacity: 0.3; }`
          : `.wl-grid .wl-grid-row > .wl-cell[aria-colindex="${cols.findIndex((c) => c.key === landedCol) + 1}"] { animation: sx-land-flash 700ms var(--sx-ease-standard); }`}</style>}
        <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {dropY !== null && <div className="sx-row-drop" aria-hidden="true" style={{ top: dropY - 2, left: pad, right: 0 }} />}
          {virtual.map((v) => {
            const item = items[v.index]!;
            const style = { position: "absolute" as const, top: 0, left: 0, right: 0, height: v.size, transform: `translateY(${v.start}px)` };
            const look = "sk" in item && item.sk ? lookOf.get(item.sk) : undefined;
            // Every line of a section carries its group's colour, which draws the bar down the group.
            const section = { "data-group": look ? look.colour ?? "accent" : undefined, "data-sk": "sk" in item && item.sk && (props.onMoveToGroup || props.onPlace) ? item.sk : undefined,
              // Another group lights up under a dragged row (not its own: there a line shows where it lands).
              "data-over": rowDrag?.overSk && rowDrag.overSk !== rowDrag.fromSk && "sk" in item && item.sk === rowDrag.overSk ? "" : undefined,
              // A section's first and last lines round the bar's corners, so a group reads as one block.
              "data-first": look && items[v.index - 1]?.kind === "group" ? "" : undefined,
              "data-last": look && items[v.index + 1]?.kind === "summary" ? "" : undefined };
            switch (item.kind) {
              case "gap": case "lead": return <div key={v.key} aria-hidden="true" style={style} />;
              case "tail": return <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} style={style} className="sx-group-tail"><div role="gridcell" className="sx-add-row">{props.groupTail}</div></div>;
              case "group":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} style={style} className="sx-group-row" data-group={item.look.colour ?? "accent"} data-collapsed={item.collapsed || undefined}
                    data-sk={props.onMoveToGroup || props.onReorderGroup || props.onPlace ? item.sk : undefined}
                    data-over={rowDrag?.overSk === item.sk && rowDrag.overSk !== rowDrag.fromSk ? "" : undefined}
                    data-dragging={(groupDrag?.sk === item.sk && !groupDrag.held) || undefined} data-landed={landedGroup === item.sk || undefined}
                    data-drags={props.onReorderGroup && item.key !== null && item.key !== undefined && (sections?.length ?? 0) > 1 ? "" : undefined}
                    onPointerEnter={props.onReorderGroup ? (e) => armGroup(item.sk, e.currentTarget) : undefined}>
                    {props.renderGroupHeader?.({ key: item.key, label: item.look.label, colour: item.look.colour, count: item.count, collapsed: item.collapsed, section: item.section, toggle: () => props.onToggleSection?.(item.sk), select: groupBox(item.sk, item.key, item.look.label) })
                      ?? <GroupHeader label={item.look.label} count={item.count} collapsed={item.collapsed} noun={noun} nouns={nouns} looks={looks} select={groupBox(item.sk, item.key, item.look.label)}
                        distribution={item.section?.summary.stages ?? null} onToggle={() => props.onToggleSection?.(item.sk)} />}
                  </div>
                );
              case "slot":
                return (
                  <div key={v.key} aria-hidden="true" style={style} className="wl-grid-row sx-row-slot" {...section}>
                    <div className="sx-row-slot-box" style={{ left: layout.titleX }}>
                      <span className="wl-cell-id">{item.row.displayId}</span><span className="sx-row-slot-title">{item.row.title}</span>
                    </div>
                  </div>
                );
              case "summary":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} aria-label={`${lookOf.get(item.sk)?.label ?? ""} summary`} style={style} className="wl-grid-row sx-summary-row" {...section}>
                    {sel && <div aria-hidden="true" className="wl-cell sx-select-cell sx-summary-cell" data-pin="" style={{ left: pad }} />}
                    <SummaryCells slots={slots} defs={defs} summary={item.section.summary} distributionField={distField?.key ?? null} looks={looks} kinds={props.footerKinds}
                      group={groupBy && "field" in groupBy ? { field: groupBy.field, key: item.section.key } : undefined} />
                  </div>
                );
              case "add":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} style={style} className="wl-grid-row sx-add-line" {...section}>
                    <AddRow noun={noun} label={item.sk ? `New ${noun} in ${lookOf.get(item.sk)?.label ?? "this group"}` : `New ${noun}`} onAdd={(t) => props.onAddInSection!(item.key, t)}
                      onPasteLines={props.onAddLines ? (lines) => props.onAddLines!(item.key, lines) : undefined} />
                  </div>
                );
              case "more":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} style={style} className="wl-grid-row sx-more-line" {...section}>
                    <div role="gridcell" className="sx-add-row">
                      {!item.loaded && props.onSectionMore && <AutoLoad sk={item.sk} load={() => props.onSectionMore!(item.key)} />}
                      <button type="button" className="sx-add-btn" onClick={() => props.onSectionMore?.(item.key)}>
                        {item.loaded ? `Show more (${item.remaining.toLocaleString("en-GB")} more)` : `Show ${item.remaining.toLocaleString("en-GB")} ${item.remaining === 1 ? noun : nouns}`}
                      </button>
                    </div>
                  </div>
                );
              case "note":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} style={style} className="wl-grid-row sx-child-line" {...section}>
                    <div role="gridcell" className="sx-add-row sx-child-note">{item.text}</div>
                  </div>
                );
              case "child-head":
                return (
                  <div key={v.key} aria-hidden="true" style={style} className="wl-grid-row sx-child-head" {...section}>
                    {sel && <div className="wl-cell sx-select-cell" data-pin="" style={{ left: pad }} />}
                    {slots.map((slot) => {
                      if ("spacer" in slot) return <div key={slot.spacer} className="sx-col-spacer" />;
                      const { col, pin } = slot;
                      const own = subItemColumn(col, item.defs, sub);
                      return (
                        <div key={col.key} className={`wl-cell${col.key === "title" ? " sx-child-head-title" : ""}`} data-align={alignOf(col)} data-pin={pin !== undefined || undefined} style={pin !== undefined ? { left: pin } : undefined}>
                          {col.key === "title" ? (item.defs.id === defs.id ? "Sub-item" : item.defs.name) : own && col.key !== "number" ? own.label : ""}
                        </div>
                      );
                    })}
                  </div>
                );
              case "child-add":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} style={style} className="wl-grid-row sx-child-line" {...section}>
                    <AddRow noun="sub-item" label={`New sub-item under ${item.parent.displayId}`} onAdd={(t) => addChild(item.parent, t)} />
                  </div>
                );
              case "child":
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} id={`row-c${item.nav}`} data-active={pos.row === item.nav}
                    style={style} className="wl-grid-row sx-child-row" {...section} onDoubleClick={(e) => openUnlessEditing(e, item.row.id)}>
                    {sel && <div role="gridcell" className="wl-cell sx-select-cell" data-pin="" style={{ left: pad }} />}
                    {renderCells(item.row, item.nav, { child: item.defs })}
                  </div>
                );
              case "row": {
                const t = tintOf(item.row);
                const picked = sel?.has(item.row.id, item.sk);
                return (
                  <div key={v.key} role="row" aria-rowindex={ariaRows.indices[v.index]} data-row-index={item.nav} id={`row-${item.nav}`}
                    aria-expanded={(props.childCounts?.[item.row.id] ?? 0) > 0 || expanded.has(item.row.id) ? expanded.has(item.row.id) : undefined}
                    aria-selected={sel ? !!picked : undefined} data-picked={picked || undefined}
                    aria-description={t?.row?.name ?? undefined}
                    data-active={pos.row === item.nav} data-tint={t?.row?.colour} data-carried={rowDrag?.row.id === item.row.id || undefined}
                    data-landed={landedRow === item.row.id || undefined}
                    style={style} className="wl-grid-row" {...section} onDoubleClick={(e) => openUnlessEditing(e, item.row.id)}>
                    {t?.row?.name && <span className="sx-tint-edge" title={t.row.name} aria-hidden="true" />}
                    {sel && selectCell(item)}
                    {renderCells(item.row, item.nav, { tints: t, sk: item.sk })}
                  </div>
                );
              }
            }
          })}
        </div>
        {props.empty && <div role="row" className="sx-grid-empty"><div role="gridcell">{props.empty}</div></div>}
        {hasMore && <div className="wl-grid-foot" aria-hidden="true">Loading more…</div>}
        {rect && (rect.r1 > rect.r0 || rect.c1 > rect.c0) && (
          <div className="sx-range-size" role="status" title={`${rect.c1 - rect.c0 + 1} columns by ${rect.r1 - rect.r0 + 1} rows`}>{rect.c1 - rect.c0 + 1} × {rect.r1 - rect.r0 + 1}</div>
        )}
      </div>
    </div>
    <HScrollBar target={scrollRef} />
  </>);
}

const EMPTY: ReadonlySet<string> = new Set();
const EMPTY_UNSAVED: ReadonlyMap<string, unknown> = new Map();
const EMPTY_IDS: ReadonlySet<Id> = new Set();
/** The changes that can put a record among another's sub-items, or take it away. */
const MOVES_CHILDREN: ReadonlySet<string> = new Set(["created", "reparented", "archived", "restored", "moved_board"]);
/** The active cell (or a range's far end): its line, and the record and group it was on. */
type Held = Pos & { key: string | null; sk: string | undefined };
/** A row moved by a drop or its menu, drawn where it went until the board agrees (`place`). */
type Move = { row: RecordRow; from: string; to: string; place?: Place };
const EMPTY_MOVES: ReadonlyMap<Id, Move> = new Map();

type DragData = Record<string | symbol, unknown>;
type Wiring = typeof import("@/components/dnd/table-wiring");
const DRAG_KINDS = ["sx-row", "sx-col", "sx-group"];
/** Where a press never starts a drag: fields, menus, the resize edge, checkboxes. */
const NO_DRAG = "input, textarea, select, [role='menu'], .sx-head-menu, .sx-group-menu, .sx-col-resize, .sx-head-info, .sx-select-box, .sx-group-fold";
const el = (tag: string, cls: string, text?: string) => { const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n; };

function rowLift(row: RecordRow, group: string | undefined, status: { label: string; colour: string } | null): HTMLElement {
  const card = el("div", "sx-row-lift");
  if (group) card.dataset.group = group;
  card.append(el("span", "sx-row-lift-id", row.displayId), el("span", "sx-row-lift-title", row.title));
  if (status) { const f = el("span", "sx-row-lift-fill", status.label); f.dataset.colour = status.colour; card.append(f); }
  return card;
}

function colLift(head: HTMLElement, ci: number, grid: HTMLElement | null): HTMLElement {
  const card = el("div", "sx-col-lift");
  card.style.width = `${Math.max(120, Math.min(280, head.offsetWidth))}px`;
  card.append(el("div", "sx-col-lift-head", head.querySelector(".sx-head-label")?.textContent ?? head.textContent ?? ""));
  const cells = [...(grid?.querySelectorAll<HTMLElement>(`.wl-grid-row[data-row-index] > [aria-colindex="${ci + 1}"]`) ?? [])].slice(0, 4);
  for (const c of cells) {
    const copy = c.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.classList.add("sx-col-lift-cell");
    card.append(copy);
  }
  return card;
}

function groupLift(label: string, group: string | undefined, count: string): HTMLElement {
  const card = el("div", "sx-group-lift");
  if (group) card.dataset.group = group;
  card.append(el("span", "sx-group-lift-name", label), el("span", "sx-group-lift-count", count));
  return card;
}
