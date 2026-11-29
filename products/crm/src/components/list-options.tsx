"use client";

import { createContext, useContext, useEffect, useRef, useState, useTransition, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Ellipsis, Eye, EyeOff, Filter, GripVertical, LockKeyhole, MoveHorizontal, SlidersHorizontal, X } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { useConfirm } from "@brand/react/Dialog";
import { buttonClass, IconButton } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { cx } from "@/components/ui";
import { useSortable } from "@/components/sortable";
import { hideColumnForEveryoneAction } from "@/app/(crm)/settings/customize/actions";
import { saveListColumnsAction } from "@/app/(crm)/list-columns-actions";
import {
  choiceOf,
  clampWidth,
  columnsCookie,
  dropColumn,
  nudgeColumn,
  resizeColumn,
  toggleColumn,
  type ArrangedColumn,
  type ColumnChoice,
  type ColumnFilter,
} from "@/modules/settings/column-choice";
import type { ListName } from "@/modules/settings/columns";

/**
 * A list's columns, on the list itself (Corwin: "nothing changed on the
 * screens people use", after Twenty's Options menu and column headers): what
 * the person sees and in what order, the team's settings one click away for an
 * admin. The person's choice is on their row (list-columns.ts, Corwin);
 * saving it refreshes the page, so the table, the cards and the board redraw
 * from the server as they always have.
 */

type Columns = {
  list: ListName;
  columns: ArrangedColumn[];
  admin: boolean;
  customize: string;
  /** Each column's filter, by column key; a column without one has no Filter in its menu. */
  filters?: Readonly<Record<string, ColumnFilter>>;
};


const ColumnsContext = createContext<Columns | null>(null);

/** Around a list's table: what its header menus act on. */
export function ColumnsProvider({ value, children }: { value: Columns; children: ReactNode }) {
  return <ColumnsContext.Provider value={value}>{children}</ColumnsContext.Provider>;
}

function useSaveChoice(list: ListName) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const save = (choice: ColumnChoice | null) =>
    start(async () => {
      // On the person's row now (Corwin), so it follows them and an agent
      // can set it; the old cookie goes, or a reset would bring it back.
      const result = await saveListColumnsAction(list, choice);
      if (result.error) {
        toast("Could not save your columns", { tone: "danger", description: result.error });
        return;
      }
      document.cookie = `${columnsCookie(list)}=; path=/; max-age=0; samesite=lax`;
      router.refresh();
    });
  return { save, pending };
}

/** The heading's width on screen now, in pixels. */
const widthOf = (keys: readonly string[]) =>
  document.querySelector(`th[data-col-keys="${CSS.escape(keys.join(","))}"]`)?.getBoundingClientRect().width ?? 160;

/** This list with one filter param set, or taken off with null: the page goes back to its first. */
function useFilterHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (param: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value === null) next.delete(param);
    else next.set(param, value);
    next.delete("page");
    const query = next.toString();
    return query ? `${pathname}?${query}` : pathname;
  };
}

/**
 * A column's filter, as the heading's menu shows it once Filter is chosen:
 * Back, its values with the one on now ticked, and Clear while one is. The
 * menu swaps to it rather than growing, so the menu stays one screen tall.
 */
function ColumnFilterItems({ filter, label, current, href, onBack }: { filter: ColumnFilter; label: string; current: string | null; href: (param: string, value: string | null) => string; onBack: () => void }) {
  return (
    <div role="group" aria-label={`Filter by ${label}`} data-column-filter="">
      <MenuItem onSelect={(event) => { event.preventDefault(); onBack(); }}>
        <ArrowLeft size={15} aria-hidden />
        Filter by {label}
      </MenuItem>
      <div role="separator" className="fx-menu-sep" />
      {/* A long list (owners, regions) scrolls inside the menu rather than past the screen. */}
      <div className="max-h-72 overflow-y-auto">
        {filter.options.map((o) => (
          <MenuItem key={o.value} asChild>
            <Link href={href(filter.param, o.value)} scroll={false} aria-current={current === o.value ? "true" : undefined}>
              <Check size={15} aria-hidden className={current === o.value ? undefined : "invisible"} />
              <span className="truncate">{o.label}</span>
            </Link>
          </MenuItem>
        ))}
      </div>
      {filter.atLeast?.length ? <AtLeast filter={filter} current={current} href={href} /> : null}
      {filter.entry ? <Typed filter={filter} current={current} href={href} /> : null}
      {current ? (
        <MenuItem asChild>
          <Link href={href(filter.param, null)} scroll={false}>
            <X size={15} aria-hidden />
            Clear this filter
          </Link>
        </MenuItem>
      ) : null}
    </div>
  );
}

/**
 * A money column's "At least" (PLAT-08): any whole amount typed in,
 * in one of the field's currencies, set as the same `cf.<key>=USD:2500` the
 * lists and `list_*` tools read. Keys stay in the box, not the menu's
 * type-to-find.
 */
function AtLeast({ filter, current, href }: { filter: ColumnFilter; current: string | null; href: (param: string, value: string | null) => string }) {
  const router = useRouter();
  const held = /^([A-Z]{3}):(\d+)$/.exec(current ?? "");
  const [amount, setAmount] = useState(held?.[2] ?? "");
  const [currency, setCurrency] = useState(held?.[1] ?? filter.atLeast![0]!);
  const whole = amount.replace(/[\s,]/g, "");
  const valid = /^\d{1,12}$/.test(whole);
  return (
    <form
      className="w-56 space-y-1.5 px-2 py-1.5"
      data-at-least=""
      onKeyDown={(event) => event.stopPropagation()}
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) router.push(href(filter.param, `${currency}:${whole}`), { scroll: false });
      }}
    >
      <label htmlFor="fx-at-least" className="block text-xs text-muted-foreground">At least</label>
      <div className="flex items-center gap-1.5">
        <input
          id="fx-at-least"
          inputMode="numeric"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="0"
          className="fx-input fx-input-sm min-w-0 flex-1"
        />
        {filter.atLeast!.length > 1 ? (
          <select value={currency} onChange={(event) => setCurrency(event.target.value)} aria-label="Currency" className="fx-input fx-input-sm w-[4.5rem]">
            {filter.atLeast!.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-muted-foreground">{currency}</span>
        )}
        <button type="submit" disabled={!valid} className={buttonClass({ size: "sm" })}>
          Apply
        </button>
      </div>
    </form>
  );
}

/**
 * A number, date or text column's typed filter: From and To set as
 * `cf.<key>=10..20` (either end blank), words as the text they contain, the
 * same values the Filter menu and the `list_*` tools read.
 */
function Typed({ filter, current, href }: { filter: ColumnFilter; current: string | null; href: (param: string, value: string | null) => string }) {
  const router = useRouter();
  const kind = filter.entry!.kind;
  const [from0 = "", to0] = current && current !== "-" ? (kind === "text" ? [current] : current.split("..")) : [];
  const [from, setFrom] = useState(from0);
  const [to, setTo] = useState(to0 ?? (kind === "text" ? "" : from0));
  const value = kind === "text" ? from.trim() : from.trim() || to.trim() ? `${from.trim()}..${to.trim()}` : "";
  const box = (label: string, v: string, set: (v: string) => void) => (
    <input
      type={kind === "date" ? "date" : "text"}
      inputMode={kind === "number" ? "decimal" : undefined}
      value={v}
      onChange={(event) => set(event.target.value)}
      placeholder={label}
      aria-label={label}
      className="fx-input fx-input-sm min-w-0 flex-1"
    />
  );
  return (
    <form
      className="w-64 space-y-1.5 px-2 py-1.5"
      data-typed-filter=""
      onKeyDown={(event) => event.stopPropagation()}
      onSubmit={(event) => {
        event.preventDefault();
        if (value) router.push(href(filter.param, value), { scroll: false });
      }}
    >
      <div className="flex items-center gap-1.5">
        {box(kind === "text" ? "Contains" : "From", from, setFrom)}
        {kind === "text" ? null : box("To", to, setTo)}
        <button type="submit" disabled={!value} className={buttonClass({ size: "sm" })}>
          Apply
        </button>
      </div>
    </form>
  );
}

/**
 * Everything a column heading does beyond its label (Corwin: "drag a
 * header to move a column, drag its edge to resize it, and filter from its
 * menu", as Twenty's headings do): its ⋯ menu, the heading itself draggable
 * onto another, and an edge at its right that resizes it. Each lands through
 * the same save as the menu, so `set_list_columns` reads back what the
 * pointer did. Double-click the edge to give the column back its own width.
 */
export function ColumnHead({ keys }: { keys: readonly string[] }) {
  const ctx = useContext(ColumnsContext);
  const { save, pending } = useSaveChoice(ctx?.list ?? "leads");
  const anchor = useRef<HTMLSpanElement>(null);
  const [resizing, setResizing] = useState(false);
  const columns = ctx?.columns;

  useEffect(() => {
    const th = anchor.current?.closest("th");
    if (!th || !columns) return;
    const mine = keys.join(",");
    th.draggable = true;
    th.dataset.colKeys = mine;
    // The sort link inside would otherwise be what a drag picks up.
    th.querySelectorAll("a").forEach((a) => (a.draggable = false));
    const ac = new AbortController();
    const on = { signal: ac.signal };
    const TYPE = "application/x-fennec-column";
    th.addEventListener("dragstart", (e) => {
      if ((e.target as HTMLElement).closest(".fx-col-edge, .fx-col-menu") || !e.dataTransfer) return e.preventDefault();
      e.dataTransfer.setData(TYPE, mine);
      e.dataTransfer.effectAllowed = "move";
      th.dataset.dragging = "";
    }, on);
    th.addEventListener("dragend", () => delete th.dataset.dragging, on);
    th.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes(TYPE) || th.dataset.dragging !== undefined) return;
      e.preventDefault();
      const box = th.getBoundingClientRect();
      th.dataset.drop = e.clientX > box.left + box.width / 2 ? "after" : "before";
    }, on);
    th.addEventListener("dragleave", () => delete th.dataset.drop, on);
    th.addEventListener("drop", (e) => {
      const from = e.dataTransfer?.getData(TYPE);
      const after = th.dataset.drop === "after";
      delete th.dataset.drop;
      if (!from) return;
      e.preventDefault();
      save(dropColumn(columns, from.split(","), keys, after));
    }, on);
    return () => {
      ac.abort();
      th.draggable = false;
    };
  }, [columns, keys, save]);

  /** Drag the edge: the heading follows the pointer and the width is saved on release. */
  const startResize = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const th = event.currentTarget.closest("th");
    if (event.button !== 0 || !th || !columns) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = th.getBoundingClientRect().width;
    let width = startWidth;
    setResizing(true);
    // A drag from the edge resizes; the heading's own drag waits until it ends.
    th.draggable = false;
    const ac = new AbortController();
    const end = (commit: boolean) => () => {
      ac.abort();
      th.draggable = true;
      setResizing(false);
      if (commit && Math.abs(width - startWidth) >= 2) save(resizeColumn(columns, keys[0]!, width));
    };
    window.addEventListener("pointermove", (e) => {
      width = clampWidth(startWidth + e.clientX - startX);
      th.style.width = `${width}px`;
    }, { signal: ac.signal });
    window.addEventListener("pointerup", end(true), { signal: ac.signal });
    window.addEventListener("pointercancel", end(false), { signal: ac.signal });
  };

  if (!ctx) return null;
  const label = keys.map((key) => ctx.columns.find((c) => c.key === key)?.label ?? key).join(" and ");
  return (
    <>
      <span ref={anchor} hidden />
      <ColumnMenu keys={keys} />
      <span
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${label}`}
        title="Drag to resize. Double-click for its own width."
        className="fx-col-edge"
        data-resizing={resizing || pending ? "" : undefined}
        onPointerDown={startResize}
        onDoubleClick={() => save(resizeColumn(ctx.columns, keys[0]!, null))}
      />
    </>
  );
}

function useSortHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (sort: string, dir: "asc" | "desc") => {
    const next = new URLSearchParams(params.toString());
    next.set("sort", sort);
    next.set("dir", dir);
    next.delete("page");
    return `${pathname}?${next.toString()}`;
  };
}

/**
 * The ⋯ on a column heading (Twenty's column menu): sort by it, hide it, move
 * it, and for an admin, edit the team's fields or hide it for everyone. `keys`
 * are the columns the heading holds (Leads pairs Company with Region).
 */
function ColumnMenu({ keys }: { keys: readonly string[] }) {
  const ctx = useContext(ColumnsContext);
  const sortHref = useSortHref();
  const filterHref = useFilterHref();
  const params = useSearchParams();
  const confirm = useConfirm();
  const { save, pending } = useSaveChoice(ctx?.list ?? "leads");
  const [, start] = useTransition();
  // The column whose filter the menu shows instead of its usual items.
  const [filtering, setFiltering] = useState<string | null>(null);
  if (!ctx) return null;
  const cols = keys.map((key) => ctx.columns.find((c) => c.key === key)).filter((c): c is ArrangedColumn => !!c && c.shown);
  const first = cols[0];
  if (!first) return null;
  const shown = ctx.columns.filter((c) => c.shown && !c.fixed);
  const at = shown.findIndex((c) => c.key === first.key);
  const hideForEveryone = (c: ArrangedColumn) =>
    void confirm({
      title: `Hide ${c.label} for everyone?`,
      message: c.custom
        ? "It comes off this list for the whole team. The field and its values stay, on each record and in Settings."
        : "It leaves this list for the whole team, and the record pages and forms too where it is a field. The values are kept, and Settings brings it back.",
      confirmLabel: "Hide for everyone",
    }).then((yes) => {
      if (!yes) return;
      start(async () => {
        const result = await hideColumnForEveryoneAction(ctx.list, c.key);
        if (result.error) toast("Could not hide it", { tone: "danger", description: result.error });
      });
    });

  return (
    <Menu>
      <MenuTrigger className="fx-col-menu" aria-label={`Options for ${cols.map((c) => c.label).join(" and ")}`} disabled={pending} onClick={() => setFiltering(null)}>
        <Ellipsis className="size-3.5" aria-hidden />
      </MenuTrigger>
      <MenuContent align="end" className="min-w-52">
        {filtering && ctx.filters?.[filtering] ? (
          <ColumnFilterItems
            filter={ctx.filters[filtering]}
            label={cols.find((c) => c.key === filtering)?.label ?? filtering}
            current={params.get(ctx.filters[filtering].param)}
            href={filterHref}
            onBack={() => setFiltering(null)}
          />
        ) : (
        <>
        {cols.map((c) => (
          <div key={c.key} role="group" aria-label={c.label}>
            {cols.length > 1 ? <p className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">{c.label}</p> : null}
            {c.sort ? (
              <>
                <MenuItem asChild>
                  <Link href={sortHref(c.sort, "asc")} scroll={false}><ArrowUp size={15} aria-hidden />Sort ascending</Link>
                </MenuItem>
                <MenuItem asChild>
                  <Link href={sortHref(c.sort, "desc")} scroll={false}><ArrowDown size={15} aria-hidden />Sort descending</Link>
                </MenuItem>
              </>
            ) : null}
            {ctx.filters?.[c.key]?.options.length ? (
              <MenuItem onSelect={(event) => { event.preventDefault(); setFiltering(c.key); }} data-column-filter-open={c.key}>
                <Filter size={15} aria-hidden />
                <span className="flex-1">{cols.length > 1 ? `Filter by ${c.label}` : "Filter"}</span>
                {params.get(ctx.filters[c.key]!.param) ? <span className="text-xs text-muted-foreground">On</span> : null}
                <ChevronRight size={15} aria-hidden className="text-muted-foreground" />
              </MenuItem>
            ) : null}
            <MenuItem onSelect={() => save(toggleColumn(ctx.columns, c.key, false))}>
              <EyeOff size={15} aria-hidden />
              {cols.length > 1 ? `Hide ${c.label}` : "Hide this column"}
            </MenuItem>
            {ctx.admin ? (
              <MenuItem tone="danger" onSelect={() => hideForEveryone(c)}>
                <EyeOff size={15} aria-hidden />
                {cols.length > 1 ? `Hide ${c.label} for everyone` : "Hide for everyone"}
              </MenuItem>
            ) : null}
          </div>
        ))}
        <div role="separator" className="fx-menu-sep" />
        <MenuItem disabled={at <= 0} onSelect={() => save(nudgeColumn(ctx.columns, first.key, -1))}>
          <ArrowLeft size={15} aria-hidden />
          Move left
        </MenuItem>
        <MenuItem disabled={at < 0 || at >= shown.length - 1} onSelect={() => save(nudgeColumn(ctx.columns, first.key, 1))}>
          <ArrowLeft size={15} aria-hidden className="rotate-180" />
          Move right
        </MenuItem>
        {/* The edge's drag, for a keyboard or a steadier hand (WCAG 2.5.7). */}
        <MenuItem onSelect={() => save(resizeColumn(ctx.columns, first.key, widthOf(keys) + 40))}>
          <MoveHorizontal size={15} aria-hidden />
          Wider
        </MenuItem>
        <MenuItem onSelect={() => save(resizeColumn(ctx.columns, first.key, widthOf(keys) - 40))}>
          <MoveHorizontal size={15} aria-hidden className="scale-x-75" />
          Narrower
        </MenuItem>
        {first.width ? (
          <MenuItem onSelect={() => save(resizeColumn(ctx.columns, first.key, null))}>
            <MoveHorizontal size={15} aria-hidden />
            Its own width
          </MenuItem>
        ) : null}
        {ctx.admin ? (
          <MenuItem asChild>
            <Link href={ctx.customize}><SlidersHorizontal size={15} aria-hidden />Edit field</Link>
          </MenuItem>
        ) : null}
        </>
        )}
      </MenuContent>
    </Menu>
  );
}

type Mode = { value: string; label: string };
type Panel = "menu" | "fields" | "layout" | "group" | "sort";

/**
 * The list toolbar's Options (Twenty's view options): Fields, each column
 * with an eye and a grip; Layout, the list's views; Group by, the board's
 * field; Sort. The Layout entries are the page's `modes`, so a view another
 * list adds (a calendar) is one more entry there.
 */
export function ListOptions({
  list,
  columns,
  admin,
  customize,
  path,
  modes,
  view,
  defaultView = "table",
  groups,
  group,
  sorts,
}: {
  /** The list whose columns it keeps; absent on a list without per-person columns (Opportunities, Tasks). */
  list?: ListName;
  columns?: ArrangedColumn[];
  admin: boolean;
  /** Settings → Customize for this record type. */
  customize?: string;
  path: string;
  modes: readonly Mode[];
  view: string;
  /** The view the list opens on with no `view` in its address. */
  defaultView?: string;
  /** The board's fields, when the list has a board. */
  groups?: readonly { key: string; label: string }[];
  group?: string;
  sorts?: readonly { key: string; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>("menu");
  const params = useSearchParams();
  const sortHref = useSortHref();
  const href = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    next.delete("page");
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    const query = next.toString();
    return query ? `${path}?${query}` : path;
  };
  const sorting = params.get("sort");
  const dir = params.get("dir");
  const modeLabel = modes.find((m) => m.value === view)?.label ?? view;
  const groupLabel = groups?.find((g) => g.key === group)?.label ?? groups?.[0]?.label;
  const entry = (to: Panel, label: string, value?: string) => (
    <button type="button" onClick={() => setPanel(to)} className="fx-options-row" data-options-entry={to}>
      <span className="flex-1 text-left">{label}</span>
      {value ? <span className="truncate text-xs text-muted-foreground">{value}</span> : null}
      <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
    </button>
  );
  const back = (title: string) => (
    <button type="button" onClick={() => setPanel("menu")} className="fx-options-row font-medium">
      <ArrowLeft className="size-4" aria-hidden />
      <span className="flex-1 text-left">{title}</span>
    </button>
  );
  const close = () => setOpen(false);

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setPanel("menu"); }}>
      <PopoverTrigger className={buttonClass({ variant: "secondary" })} data-list-options="">
        <SlidersHorizontal className="size-4" aria-hidden />
        Options
      </PopoverTrigger>
      <PopoverContent aria-label="List options" align="end" className="w-80 max-w-[calc(100vw-2rem)] p-1.5">
        {panel === "menu" ? (
          <div>
            {list && columns ? entry("fields", "Fields", `${columns.filter((c) => c.shown).length} shown`) : null}
            {entry("layout", "Layout", modeLabel)}
            {groups?.length ? entry("group", "Group by", groupLabel) : null}
            {sorts?.length ? entry("sort", "Sort", sorts.find((s) => s.key === sorting)?.label) : null}
            {admin && customize ? (
              <>
                <div role="separator" className="fx-menu-sep" />
                <Link href={customize} onClick={close} className="fx-options-row text-accent-700">
                  <SlidersHorizontal className="size-4" aria-hidden />
                  <span className="flex-1">Edit fields for everyone</span>
                </Link>
              </>
            ) : null}
          </div>
        ) : panel === "fields" && list && columns ? (
          <div>
            {back("Fields")}
            {/* Drawn afresh from what the page read once a save has refreshed it. */}
            <FieldsPanel key={columns.map((c) => `${c.key}:${c.shown}`).join()} list={list} columns={columns} admin={admin} />
          </div>
        ) : panel === "layout" ? (
          <div>
            {back("Layout")}
            {modes.map((m) => (
              <Link key={m.value} href={href({ view: m.value === defaultView ? null : m.value })} onClick={close} aria-current={m.value === view ? "true" : undefined} className="fx-options-row aria-[current=true]:font-semibold aria-[current=true]:text-accent-700">
                <span className="flex-1">{m.label}</span>
              </Link>
            ))}
          </div>
        ) : panel === "group" && groups ? (
          <div>
            {back("Group by")}
            <p className="px-2.5 pb-1 text-xs text-muted-foreground">Opens the board, a column per value.</p>
            {groups.map((g) => (
              <Link key={g.key} href={href({ view: defaultView === "board" ? null : "board", group: g.key })} onClick={close} aria-current={view === "board" && g.label === groupLabel ? "true" : undefined} className="fx-options-row aria-[current=true]:font-semibold aria-[current=true]:text-accent-700">
                <span className="flex-1">{g.label}</span>
              </Link>
            ))}
          </div>
        ) : panel === "sort" && sorts ? (
          <div className="max-h-96 overflow-y-auto">
            {back("Sort")}
            {sorts.map((s) => (
              <div key={s.key} className="fx-options-row">
                <span className={cx("flex-1", s.key === sorting && "font-semibold text-accent-700")}>{s.label}</span>
                <Link href={sortHref(s.key, "asc")} onClick={close} aria-label={`${s.label}, ascending`} aria-current={s.key === sorting && dir === "asc" ? "true" : undefined} className="rounded p-1 hover:bg-secondary aria-[current=true]:text-accent-700"><ArrowUp className="size-3.5" aria-hidden /></Link>
                <Link href={sortHref(s.key, "desc")} onClick={close} aria-label={`${s.label}, descending`} aria-current={s.key === sorting && dir !== "asc" ? "true" : undefined} className="rounded p-1 hover:bg-secondary aria-[current=true]:text-accent-700"><ArrowDown className="size-3.5" aria-hidden /></Link>
              </div>
            ))}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Every column with an eye to show or hide it and a grip to move it; the person's own. */
function FieldsPanel({ list, columns, admin }: { list: ListName; columns: ArrangedColumn[]; admin: boolean }) {
  const [shown, setShown] = useState(columns);
  const { save } = useSaveChoice(list);
  const keep = (next: ArrangedColumn[]) => {
    setShown(next);
    save(choiceOf(next));
  };
  const sortable = useSortable({
    items: shown,
    keyOf: (c) => c.key,
    labelOf: (c) => c.label,
    locked: (c) => Boolean(c.fixed),
    onChange: (next) => keep(next),
  });
  return (
    <>
      <ol className="max-h-80 overflow-y-auto" data-fields-panel="">
        {sortable.items.map((c) => (
          <li key={c.key} {...sortable.item(c.key)} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 data-dragging:bg-accent-50">
            {c.fixed ? (
              <span className="grid size-7 place-items-center text-muted-foreground"><LockKeyhole className="size-3.5" aria-hidden /></span>
            ) : (
              <IconButton type="button" aria-label={`Drag ${c.label}`} className="size-7 shrink-0 cursor-grab touch-none text-muted-foreground" {...sortable.grip(c.key)}>
                <GripVertical aria-hidden className="size-4" />
              </IconButton>
            )}
            <span className={cx("min-w-0 flex-1 truncate text-sm", !c.shown && "text-muted-foreground")}>
              {c.label}
              {c.custom ? <span className="ml-1.5 text-xs text-muted-foreground">Your field</span> : null}
              {c.everyone ? <span className="ml-1.5 text-xs text-muted-foreground">Hidden for everyone</span> : null}
            </span>
            {c.fixed || c.everyone ? null : (
              <IconButton
                type="button"
                aria-label={c.shown ? `Hide ${c.label}` : `Show ${c.label}`}
                aria-pressed={c.shown}
                className={cx("size-7 shrink-0", c.shown ? "text-foreground" : "text-muted-foreground")}
                onClick={() => keep(shown.map((x) => (x.key === c.key ? { ...x, shown: !x.shown } : x)))}
              >
                {c.shown ? <Eye className="size-4" aria-hidden /> : <EyeOff className="size-4" aria-hidden />}
              </IconButton>
            )}
          </li>
        ))}
      </ol>
      {sortable.announcer}
      <div role="separator" className="fx-menu-sep" />
      <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
        {admin ? "Your own columns. What everyone sees is set under Edit fields for everyone." : "Your own columns, wherever you sign in. A manager sets the fields everyone has."}
      </p>
      <button type="button" className="fx-options-row text-xs text-muted-foreground" onClick={() => save(null)}>
        Back to the team&apos;s columns
      </button>
    </>
  );
}
