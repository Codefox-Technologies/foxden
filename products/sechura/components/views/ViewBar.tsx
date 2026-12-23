"use client";

import { attempt } from "@/lib/ui/attempt";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarClock, CalendarDays, ChartColumn, Check, ClipboardList, EyeOff, Gauge, GanttChart, Kanban, LayoutGrid, Lock, MoreHorizontal, Palette, Plus, Rows3, Search, Settings2, Table2, UserRound, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useSortable } from "@/components/dnd/sortable";
import { moved } from "@/lib/ui/sortable";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { BoardView, ViewDefinition, ViewKind } from "@/lib/core/views/types";
import type { Person } from "@/lib/ui/directory";
import { applyMenuValues, filterFacets, groupFacet, menuValues } from "@/lib/ui/filter-facets";
import { FilterBuilder, PersonFilter, SortPanel } from "./configure/Toolbar";
import type { ViewState } from "@/lib/ui/view-state";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { MenuItem } from "@/packages/brand/react/Popover";
import { LazyMenu, LazyPopover } from "./configure/Lazy";
import { toast } from "@/packages/brand/react/Toaster";
import { holdsValue } from "@/lib/ui/field-kinds";
import { useRouter } from "next/navigation";
import { renamePersonalViewAction, saveViewAction } from "@/app/(work)/actions";
import { reorderViewsAction as reorderViewsRaw } from "@/app/(work)/view-settings-actions";
import { tracked } from "@/lib/ui/in-flight";
import { ATTR_LABELS, attrLabel } from "./table/columns";
import { sentForApproval, useMaybeConfigure } from "./configure/useConfigure";
import { InlineError, inlineResult, useInlineEdit, type InlineResult } from "@/components/ui/inline-edit";
import { SaveAsMineDialog, ViewMenu } from "./ViewMenu";

/** In the URL state like the filter, so Save view keeps it. The title always shows. */
function HidePicker({ defs, shown, saved, onChange, cards = false }: { defs: ObjectTypeDef; shown: readonly string[]; saved: readonly string[]; onChange: (next: string[]) => void; cards?: boolean }) {
  const all: Array<[string, string]> = [
    ...Object.keys(ATTR_LABELS).filter((k) => k !== "title").map((k): [string, string] => [k, attrLabel(defs, k)]),
    ...defs.fields.filter((f) => !f.archivedAt && holdsValue(f)).map((f): [string, string] => [f.key, f.name]),
  ];
  // Ticks follow the click at once; the URL (and the table) catch up with the navigation.
  const [ticked, setTicked] = useState<readonly string[]>(shown);
  useEffect(() => { setTicked(shown); }, [shown]);
  const toggle = (key: string, on: boolean) => {
    const next = on ? [...ticked, key] : ticked.filter((k) => k !== key);
    setTicked(next);
    onChange(next);
  };
  const [q, setQ] = useState("");
  const shownAll = q.trim() ? all.filter(([, label]) => label.toLowerCase().includes(q.trim().toLowerCase())) : all;
  const setMany = (keys: string[]) => { setTicked(keys); onChange(keys); };
  const changed = JSON.stringify(shown) !== JSON.stringify(saved);
  const label = cards ? "Hide card fields" : "Hide columns";
  return (
    // Lazy: closed, the toolbar's panels are plain buttons, so first paint carries none of them.
    <LazyPopover className="fx-btn fx-btn-ghost fx-btn-sm" label={label} active={changed} panelLabel={cards ? "Fields the cards show" : "Columns shown"} panelClass="sx-columns-panel"
      trigger={<><EyeOff size={16} strokeWidth={1.75} aria-hidden />Hide</>}>
        <p className="sx-panel-title">{cards ? "Fields on the cards" : "Columns shown"}</p>
        {all.length > 8 && (
          <div className="sx-columns-tools">
            <input className="fx-input fx-input-sm" aria-label="Find a column" placeholder="Find a column" value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => setMany(["title", ...all.map(([k]) => k)])}>Show all</button>
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => setMany(["title"])}>Hide all</button>
          </div>
        )}
        <fieldset className="wl-form-set sx-columns-list">
          <legend className="fx-sr-only">Show</legend>
          {shownAll.map(([key, l]) => (
            <label key={key} className="sx-switch-row">
              <span>{l}</span>
              <button type="button" role="switch" className="sx-switch" aria-checked={ticked.includes(key)} onClick={() => toggle(key, !ticked.includes(key))} />
            </label>
          ))}
        </fieldset>
    </LazyPopover>
  );
}

function GroupByPicker({ defs, value, onChange, lanes = false, required = false }: { defs: ObjectTypeDef; value: string | null; onChange: (key: string | null) => void; lanes?: boolean; required?: boolean }) {
  const options = groupFacet(defs).options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  const [open, setOpen] = useState(false);
  if (!options.length) return null;
  const current = options.find((o) => o.value === `f.${value}`);
  const word = lanes ? "Swimlanes" : "Group by";
  const pick = (key: string | null) => { onChange(key); setOpen(false); };
  return (
    <LazyPopover open={open} onOpenChange={setOpen} className="fx-btn fx-btn-ghost fx-btn-sm" active={!!current} label={current ? `${word}: ${current.label}` : word}
      panelLabel={word} panelClass="sx-pick-panel"
      trigger={<><Rows3 size={16} strokeWidth={1.75} aria-hidden />{current ? <span className="sx-tool-value">{current.label}</span> : word}</>}>
        <p className="sx-panel-title">{lanes ? "Swimlanes by" : "Group items by"}</p>
        <div role="group" aria-label={word} className="sx-pick-list">
          {!required && <button type="button" aria-pressed={!current} className="sx-pick" onClick={() => pick(null)}>
            <span>{lanes ? "No swimlanes" : "No grouping"}</span>{!current && <Check size={14} strokeWidth={2} aria-hidden />}
          </button>}
          {options.map((o) => (
            <button key={o.value} type="button" aria-pressed={o.value === current?.value} className="sx-pick" onClick={() => pick(o.value.slice(2))}>
              <span>{o.label}</span>{o.value === current?.value && <Check size={14} strokeWidth={2} aria-hidden />}
            </button>
          ))}
        </div>
    </LazyPopover>
  );
}

function ViewTab({ v, boardKey, active, canRename, menu, onSave, sortable, handle }: {
  v: BoardView; boardKey: string; active: boolean; canRename: boolean;
  menu: (onRename: () => void) => ReactNode;
  onSave: (name: string) => Promise<InlineResult>;
  /** The tab's name is its grip. */
  sortable?: { ref: (el: HTMLElement | null) => void; style?: CSSProperties; "data-sort"?: "slot" | "landed" };
  handle?: (el: HTMLElement | null) => void;
}) {
  const Icon = ICONS[v.kind] ?? Table2;
  const edit = useInlineEdit({ value: v.name, version: v, required: true, emptyMessage: "A view needs a name. Type one, or press Escape.", onSave });
  const link = useRef<HTMLAnchorElement | null>(null);
  const router = useRouter();
  const href = `/b/${boardKey}?view=${v.key}`;
  const warm = () => router.prefetch(href);
  const start = () => { if (canRename) edit.start(link.current); };
  return (
    <div className="sx-vtab" data-active={active || undefined} data-view={v.key} {...sortable}>
      {edit.editing ? (
        <span className="sx-vtab-edit sx-inline">
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          <input className="sx-vtab-input" aria-label={`Rename the view ${v.name}`} maxLength={200} size={Math.max(6, edit.draft.length + 1)} {...edit.field} />
          <InlineError edit={edit} />
        </span>
      ) : (
        // A link drags itself natively (its address); in a sortable strip the tab drags instead.
        <Link ref={(el) => { link.current = el; edit.homeRef(el); handle?.(el); }} href={href} className="wl-tab" aria-current={active ? "page" : undefined}
          // Only the tab about to be opened: in view, every tab was fetched again at each board refresh.
          prefetch={false} onPointerEnter={warm} onPointerDown={warm} onFocus={warm}
          draggable={sortable ? false : undefined}
          data-flash={edit.flash || undefined}
          title={v.locked ? "Locked: only the board's owner or a manager can change it" : v.personal ? `${edit.shown}: only you see this view` : canRename ? `${edit.shown} (double-click to rename)` : edit.shown}
          onDoubleClick={(e) => { if (canRename) { e.preventDefault(); start(); } }}
          onKeyDown={(e) => { if (e.key === "F2" && canRename) { e.preventDefault(); start(); } }}>
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          <span className="sx-vtab-name">{edit.shown}</span>
          {v.locked && <Lock size={12} aria-label="locked" className="wl-tab-lock" />}
        </Link>
      )}
      {active && !edit.editing && menu(start)}
    </div>
  );
}

/**
 * Reset and Save view are offered only when the screen differs from the saved view; on a locked view, Save as
 * my view.
 */
type Props = {
  boardKey: string;
  views: readonly BoardView[];
  view: BoardView;
  defs: ObjectTypeDef;
  people: readonly Person[];
  state: ViewState;
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  onState: (next: ViewState) => void;
  onReset: () => void;
  onSave: () => void;
  menu: { definition: ViewDefinition; canKeepPersonal: boolean; canLockViews: boolean; onGo: (key: string | null) => void };
  /** Opens "New view"; absent when the viewer can't save views. */
  onNewView?: () => void;
  lead?: ReactNode;
  /** "Filter by <column>" from a header opens the filter builder with a rule on it. */
  filterSeed?: { key: string; n: number } | null;
  count?: ReactNode;
  onColourRows?: () => void;
  display?: ReactNode;
  /** Opens the view's settings panel; absent when this person can't change the view. */
  onSettings?: () => void;
};

export const ICONS: Record<ViewKind, typeof Table2> = {
  table: Table2, kanban: Kanban, calendar: CalendarDays, timeline: GanttChart, chart: ChartColumn, form: ClipboardList,
  workload: Gauge, dispatch: CalendarClock, gallery: LayoutGrid,
};

// A tab reorder holds the page while it is out, as every other view save does (lib/ui/in-flight.ts).
const reorderViewsAction = tracked(reorderViewsRaw);

export function ViewBar({ boardKey, views, view, defs, people, state, dirty, canSave, saving, onState, onReset, onSave, menu, onNewView, lead, filterSeed, count, onColourRows, display, onSettings }: Props) {
  const cfg = useMaybeConfigure();
  const router = useRouter();
  // A form reads no records, so it has no filter. Grouping has its own control (Group by).
  const facets = view.kind === "form" ? [] : filterFacets(defs, people);
  const { values, rest } = menuValues(state, defs, people);
  const [search, setSearch] = useState(state.search);
  const settled = useDebounced(search, 250);
  useEffect(() => { if (settled !== state.search) onState({ ...state, search: settled }); }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSearch(state.search); }, [state.search]);
  const [saveAs, setSaveAs] = useState(false);
  const lockedForMe = !view.personal && view.locked && !menu.canLockViews;

  // A deep link or a newly saved view can land beyond the visible tabs.
  // Reveal the whole tab, including its menu, without moving the page.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = strip.current;
    const active = bar?.querySelector(".sx-vtab[data-active]");
    if (!bar || !active) return;
    const bounds = bar.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left;
    else if (tab.right > bounds.right) bar.scrollLeft += tab.right - bounds.right;
  }, [boardKey, view.key, view.personal, view.name]);

  const tabId = (v: BoardView) => `${v.personal ? "p" : "s"}:${v.key}`;
  // A board's default tab (not saved yet) renames too: the rename saves it, with the name.
  const canRename = (v: BoardView) => v.personal || !!cfg?.canPropose;
  // An admin's order is written at once; anyone else's is proposed (lib/ui/views.ts).
  const shared = views.filter((v) => !v.personal);
  const order = shared.map((v) => v.key);
  const canOrder = !!cfg?.canPropose && shared.length > 1 && shared.every((v) => v.id);
  async function moveView(key: string, to: number): Promise<boolean> {
    const next = moved(order, key, to);
    if (next.join() === order.join()) return false;
    const res = await attempt(reorderViewsAction({ board: boardKey, order: next }));
    if (!res.ok || !res.data) { toast(res.error ?? "The views weren't moved.", { tone: "danger" }); return false; }
    if (!res.data.applied) { toast(sentForApproval(res.details?.needs), { tone: "success" }); return false; }
    router.refresh();
    return true;
  }
  const sort = useSortable({ kind: "sx-vtab", ids: order, axis: "horizontal", enabled: canOrder, tilt: 1, onMove: moveView });
  const at = order.indexOf(view.key);
  const tab = (v: BoardView) => (
    <ViewTab key={tabId(v)} v={v} boardKey={boardKey} active={v.key === view.key && v.personal === view.personal} canRename={canRename(v)}
      {...(!v.personal && canOrder ? { sortable: sort.item(v.key), handle: sort.handle(v.key) } : {})}
      menu={(onRename) => (
        <ViewMenu boardKey={boardKey} view={view} definition={menu.definition} canKeepPersonal={menu.canKeepPersonal} canLockViews={menu.canLockViews}
          sharedKeys={views.filter((x) => !x.personal && x.id).map((x) => x.key)} onGo={menu.onGo}
          onRename={canRename(view) ? onRename : undefined} onSaveAsMine={() => setSaveAs(true)} onSettings={onSettings}
          onMove={!view.personal && canOrder ? { left: at > 0 ? () => void moveView(view.key, at - 1) : undefined, right: at < order.length - 1 ? () => void moveView(view.key, at + 1) : undefined } : undefined} />
      )}
      onSave={async (n) => {
        if (v.personal) {
          const res = await attempt(renamePersonalViewAction({ board: boardKey, key: v.key, name: n }));
          if (!res.ok || !res.data) return { status: "refused", error: res.error ?? "The view wasn't renamed." };
          toast(`Renamed to "${res.data.name}".`, { tone: "success" });
          menu.onGo(v.key === view.key ? res.data.key : view.key);
          return { status: "saved" };
        }
        if (!cfg) return { status: "refused" };
        if (!v.id) {
          // Saved as it stands (its saved look, not what the screen has changed), under the new name.
          const res = await attempt(saveViewAction({ board: boardKey, key: v.key, name: n, kind: v.kind, definition: v.definition }));
          if (!res.ok) return { status: "refused", error: res.error ?? "The view wasn't renamed." };
          if (!res.data) { toast(sentForApproval(res.details?.needs), { tone: "success" }); return { status: "sent" }; }
          toast(`Renamed to "${res.data.name}".`, { tone: "success" });
          router.refresh();
          return { status: "saved" };
        }
        return inlineResult(await cfg.change([{ op: "update_view", board: boardKey, key: v.key, set: { name: n } }], { summary: `Renamed view ${v.name} to ${n}`, quiet: true }));
      }} />
  );

  const groupKey = state.groupBy && "field" in state.groupBy ? state.groupBy.field : null;
  const canGroup = view.kind === "table" || view.kind === "gallery" || view.kind === "kanban" || view.kind === "chart";

  return (
    <>
      <div ref={strip} className="sx-tabstrip sx-vtabs">
        <nav ref={sort.listRef} className="wl-tabs" aria-label="Board views" data-sorting={sort.sorting || undefined}>
          {views.filter((v) => !v.personal).map((v) => tab(v))}
          {onNewView && (
            <button type="button" className="sx-vtab-add" onClick={onNewView} aria-label="New view" title="Add a view">
              <Plus size={16} strokeWidth={2} aria-hidden />
            </button>
          )}
        </nav>
        {views.some((v) => v.personal) && (
          <nav className="wl-tabs wl-tabs-mine" aria-label="Your views">
            <span className="wl-tabs-label" aria-hidden><UserRound size={14} strokeWidth={2} />Mine</span>
            {views.filter((v) => v.personal).map((v) => tab(v))}
          </nav>
        )}
        {onSettings && (
          <button type="button" className="sx-icon-btn sx-vtab-settings" onClick={onSettings} aria-label={`Settings for the view ${view.name}`} title="View settings">
            <Settings2 size={16} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        <span className="wl-spacer" />
        {count}
      </div>
      <div className="wl-viewbar sx-toolbar" role="toolbar" aria-label="View">
        {lead}
        {view.kind !== "form" && (
          <label className="sx-search" data-filled={search ? "" : undefined}>
            <Search size={16} strokeWidth={1.75} aria-hidden />
            <input type="search" aria-label="Search this board" placeholder="Search" data-fx-search="" value={search} onChange={(e) => setSearch(e.target.value)} />
            {search && <button type="button" className="sx-search-clear" aria-label="Clear the search" onClick={() => setSearch("")}><X size={14} strokeWidth={2} aria-hidden /></button>}
          </label>
        )}
        {view.kind !== "form" && <PersonFilter defs={defs} people={people} filter={state.filter} onFilter={(filter) => onState({ ...state, filter })} />}
        {facets.length > 0 && <FilterMenu size="sm" facets={facets} value={values}
          onValueChange={(next) => onState({ ...state, ...applyMenuValues(next, rest, defs), groupBy: state.groupBy, sort: state.sort })} />}
        {view.kind !== "form" && <FilterBuilder board={boardKey} defs={defs} people={people} filter={state.filter} seed={filterSeed} onFilter={(filter) => onState({ ...state, filter })} />}
        {view.kind !== "form" && view.kind !== "chart" && <SortPanel defs={defs} sort={state.sort} onSort={(sort) => onState({ ...state, sort })} />}
        {(view.kind === "table" || view.kind === "kanban" || view.kind === "gallery") && (
          <HidePicker defs={defs} shown={state.columns ?? view.definition.columns} saved={view.definition.columns} onChange={(columns) => onState({ ...state, columns })} cards={view.kind !== "table"} />
        )}
        {canGroup && <GroupByPicker required={view.kind === "chart"} defs={defs} value={groupKey} lanes={view.kind === "kanban"} onChange={(key) => onState({ ...state, groupBy: key ? { field: key } : null })} />}
        {display}
        {onColourRows && (
          <LazyMenu className="fx-btn fx-btn-ghost fx-btn-sm fx-btn-icon" label="More view options" title="More view options" align="end"
            icon={<MoreHorizontal size={16} strokeWidth={1.75} aria-hidden />}>
            <MenuItem onSelect={onColourRows}><span className="fx-menu-icon"><Palette size={16} /></span>Colour rows and cells…</MenuItem>
          </LazyMenu>
        )}
        <span className="wl-spacer" />
        {dirty && (
          <div className="sx-unsaved" role="status">
            <span className="sx-unsaved-dot" aria-hidden />
            <span className="sx-unsaved-text">{lockedForMe ? "Locked view changed" : "View changed"}</span>
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={onReset}>Reset</button>
            {canSave
              ? <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" disabled={saving} onClick={onSave}>{saving ? "Saving…" : "Save view"}</button>
              : lockedForMe && menu.canKeepPersonal && <button type="button" className="fx-btn fx-btn-primary fx-btn-xs" onClick={() => setSaveAs(true)}>Save as my view</button>}
          </div>
        )}
      </div>
      {saveAs && <SaveAsMineDialog boardKey={boardKey} view={view} definition={menu.definition} open={saveAs} onOpenChange={setSaveAs} onGo={menu.onGo} />}
    </>
  );
}
