"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Avatar } from "./Avatar";
import { cx } from "./cx";
import { matchFields, rankFuzzy } from "./fuzzy";
import { Highlight } from "./Highlight";
import { segmentedPick, segmentedThumb } from "./choice-state";
import { logicalKey } from "./locale-defaults";
import { readingDirection, useLocale } from "./locale";
import { menuSeek, rove } from "./overlay";
import { useKeydown } from "./use-keydown";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover";

/**
 * The suite's list filter, in both list idioms:
 * - a GET form: pass `name`. A hidden input carries the value, an empty string when cleared, so a list that
 * defaults a filter can tell "cleared" from "absent". `submitOnChange` uses `requestSubmit()`, so the form's
 * validation and handlers run.
 * - a client list: pass `value` + `onValueChange`.
 * A search box appears past eight options.
 */

export type FilterOption =
  | string
  | {
  /** Stable filter value posted to a form or returned on selection. */
  value: string;
  /** Human-readable choice name. */
  label: string;
  /** Secondary content displayed beside the choice. */
  hint?: ReactNode;
  /** True draws initials from label; a string supplies a different name for the initials. */
  avatar?: boolean | string;
  /** Decorative choice icon when an avatar is not supplied. */
  icon?: ReactNode;
};

type Norm = { value: string; label: string; hint?: ReactNode; avatar?: boolean | string; icon?: ReactNode };

type SegNorm = { value: string; label: ReactNode; hint?: ReactNode; icon?: ReactNode; href?: string; title?: string };

const norm = (o: FilterOption): Norm => (typeof o === "string" ? { value: o, label: o } : o);

export interface FilterPickerProps {
  /** What the filter narrows by, the pill's label and the listbox's name. */
  label: string;
  /** Available filter choices in display order. */
  options: readonly FilterOption[];
  /** Controlled filter value; an empty string clears the filter. */
  value?: string;
  /** Initial filter value; defaults to an empty string. */
  defaultValue?: string;
  /** Called with the next selected value after a user change. */
  onValueChange?: (value: string) => void;
  /** Form field name; renders a hidden input. */
  name?: string;
  /** Submit the enclosing form on every change. */
  submitOnChange?: boolean;
  /**
   * The row that clears the filter ("Any owner"), or `null` for a filter that
   * always holds a value (a sort, a period). Defaults to messages.filter.anyOption, `Any <label>` in English.
   */
  anyLabel?: string | null;
  /** `true`/`false` forces the search box; unset shows it past eight options. */
  search?: boolean;
  /** Control size register; defaults to "default". */
  size?: "default" | "sm";
  /** Disables user interaction. */
  disabled?: boolean;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}

/** Selects one filter through a searchable popover and optional hidden form field. */
export function FilterPicker({
  label,
  options,
  value: controlled,
  defaultValue = "",
  onValueChange,
  name,
  submitOnChange,
  anyLabel,
  search,
  size = "default",
  disabled,
  className,
}: FilterPickerProps) {
  const m = useLocale().messages.filter;
  const [own, setOwn] = useState(defaultValue);
  const value = controlled ?? own;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const hidden = useRef<HTMLInputElement>(null);
  const listId = useId();

  const clearable = anyLabel !== null;
  const any = anyLabel ?? m.anyOption(label);
  const all = useMemo(() => options.map(norm), [options]);
  const current = all.find((o) => o.value === value);
  const active = clearable ? value !== "" : false;
  const searchable = search ?? all.length > 8;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? all.filter((o) => o.label.toLowerCase().includes(q)) : all;
  }, [all, query]);

  const pick = (next: string) => {
    setOpen(false);
    setQuery("");
    if (next === value) return;
    if (controlled === undefined) setOwn(next);
    onValueChange?.(next);
    if (submitOnChange && hidden.current) {
      // The DOM has to hold the new value before the form reads it.
      hidden.current.value = next;
      hidden.current.form?.requestSubmit();
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const inSearch = (event.target as HTMLElement).tagName === "INPUT";
    if (inSearch && event.key === "Enter") {
      // Enter takes the best match; the clear row is hidden while a query is typed, so that is always the first row.
      event.preventDefault();
      if (query) list[0]?.click();
      return;
    }
    let next = rove(event.key, list.length, at);
    if (next === null && !inSearch && event.key.length === 1 && /\S/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey)
      next = menuSeek(list.map((el) => el.textContent ?? ""), at, event.key);
    if (next === null) return;
    event.preventDefault();
    list[next]?.focus();
  };

  const row = (o: Norm, key: string) => {
    const selected = o.value === value;
    return (
      <button
        key={key}
        type="button"
        role="option"
        aria-selected={selected}
        data-autofocus={!searchable && selected ? "" : undefined}
        className="fx-filter-option"
        onClick={() => pick(o.value)}
      >
        <svg className="fx-filter-check" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
        {o.avatar ? <Avatar name={typeof o.avatar === "string" ? o.avatar : o.label} size="xs" /> : null}
        <span className="fx-filter-option-label">{o.label}</span>
        {o.hint !== undefined ? <span className="fx-filter-option-hint">{o.hint}</span> : null}
      </button>
    );
  };

  return (
    <span className={cx("fx-filter", size === "sm" && "fx-filter-sm", className)} data-active={active ? "" : undefined}>
      {name ? <input ref={hidden} type="hidden" name={name} value={value} /> : null}
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger className="fx-filter-trigger" disabled={disabled} aria-label={current && active ? m.selected(label, current.label) : label}>
          <span className="fx-filter-label">{label}</span>
          {active && current ? (
            <span className="fx-filter-value">
              {current.avatar ? <Avatar name={typeof current.avatar === "string" ? current.avatar : current.label} size="xs" /> : null}
              {current.label}
            </span>
          ) : !clearable && current ? (
            <span className="fx-filter-value">{current.label}</span>
          ) : null}
          <svg className="fx-filter-chevron" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 6l4 4 4-4" />
          </svg>
        </PopoverTrigger>
        <PopoverContent className="fx-filter-panel" onKeyDown={keyDown}>
          {searchable ? (
            <input
              className="fx-filter-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={m.find(label)}
              aria-label={m.find(label)}
              aria-controls={listId}
              data-autofocus=""
              autoComplete="off"
              spellCheck={false}
            />
          ) : null}
          <div id={listId} role="listbox" aria-label={label}>
            {clearable && !query ? row({ value: "", label: any }, "") : null}
            {shown.map((o) => row(o, o.value))}
            {shown.length === 0 ? <p className="fx-filter-empty">{m.noMatches(label, query)}</p> : null}
          </div>
        </PopoverContent>
      </Popover>
      {active ? (
        <button type="button" className="fx-filter-clear" aria-label={m.clear(label)} disabled={disabled} onClick={() => pick("")}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
          </svg>
        </button>
      ) : null}
    </span>
  );
}

/**
 * Two to five mutually exclusive choices that are all worth seeing at once,
 * a status (Open / Won / Lost), a period, a view. Where a select hides the
 * other options behind a press, this shows them, and the thumb slides to the
 * choice so the change is seen rather than inferred.
 *
 * A radiogroup with roving focus (arrows move and choose, as native radios
 * do). `name` renders a hidden input for a GET form; `submitOnChange`
 * submits it.
 */
export function Segmented({
  label,
  options,
  value: controlled,
  defaultValue,
  onValueChange,
  name,
  submitOnChange,
  size = "default",
  variant = "tray",
  current = "page",
  className,
}: {
  /** Accessible name of the segmented choice group. */
  label: string;
  /** Choices in display order; options with href render as navigation links. */
  options: readonly (FilterOption | {
  /** Stable value identifying this navigation segment. */
  value: string;
  /** Visible content of this navigation segment; a node, so a count can sit beside the words. */
  label: ReactNode;
  /** Destination URL for a navigation segment. */
  href?: string;
  /** Supporting guidance displayed with the control. */
  hint?: ReactNode;
  /** Decorative icon displayed before the label. */
  icon?: ReactNode;
  /** Native tooltip of a navigation segment. */
  title?: string;
})[];
  /** `tray` (default) is the inset track with a sliding thumb; `underline` is the flat row whose current item carries a rule, for a page's tabs. Link rows only. */
  variant?: "tray" | "underline";
  /** What aria-current says on the chosen link: "page" (default) for a nav of pages, "true" for a filter or view switch whose options are one page's states. */
  current?: "page" | "true";
  /** Selected option value; pass onValueChange when controlling the group. */
  value?: string;
  /** Initial selected value; defaults to the first option. */
  defaultValue?: string;
  /** Called with the next selected value after a user change. */
  onValueChange?: (value: string) => void;
  /** Name of the hidden form input. */
  name?: string;
  /** Submits the enclosing form after selecting a different value. */
  submitOnChange?: boolean;
  /** Control size register; defaults to "default". */
  size?: "default" | "sm";
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const all: SegNorm[] = options.map(o => typeof o === "string" ? { value: o, label: o } : o as SegNorm);
  const [own, setOwn] = useState(defaultValue ?? all[0]?.value ?? "");
  // The choice pressed is shown chosen from the press until the page answers. Any answer ends it: a new value, the
  // page drawn again with the same one, Back, or ten seconds.
  const [asked, setAsked] = useState<string | null>(null);
  const settled = controlled ?? own;
  const value = asked ?? settled;
  useEffect(() => setAsked(null), [settled, options]);
  useEffect(() => {
    if (asked === null) return;
    const giveUp = () => setAsked(null);
    const late = setTimeout(giveUp, 10_000);
    window.addEventListener("popstate", giveUp);
    return () => {
      clearTimeout(late);
      window.removeEventListener("popstate", giveUp);
    };
  }, [asked]);
  const hidden = useRef<HTMLInputElement>(null);
  const { index: picked, tabStop } = segmentedPick(all.map((o) => o.value), value);
  const index = tabStop;
  const row = useRef<HTMLDivElement>(null);
  const flat = variant === "underline";

  // A row wider than its place scrolls and its items are not equal, so the thumb is measured to the chosen item,
  // again whenever a size changes. Until then the thumb sits by index.
  useEffect(() => {
    const el = row.current;
    if (!el || flat) return;
    const place = (scroll: boolean) => {
      const item = el.querySelector<HTMLElement>('.fx-seg-item:is([aria-checked="true"], [aria-current="page"], [aria-current="true"])');
      if (!item) return;
      const at = segmentedThumb(item, el);
      el.style.setProperty("--fx-seg-x", `${at.x}px`);
      el.style.setProperty("--fx-seg-w", `${at.w}px`);
      el.dataset.measured = "";
      if (scroll && at.scrollLeft !== el.scrollLeft) el.scrollLeft = at.scrollLeft;
    };
    place(true);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => place(false));
    observer?.observe(el);
    for (const child of el.children) observer?.observe(child);
    return () => observer?.disconnect();
  }, [value, all.length, flat]);

  const pick = (next: string) => {
    if (next === value) return;
    if (controlled === undefined) setOwn(next);
    onValueChange?.(next);
    if (submitOnChange && hidden.current) {
      hidden.current.value = next;
      hidden.current.form?.requestSubmit();
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Under rtl the row runs from the right, so ArrowLeft is the next choice.
    const key = logicalKey(event.key, readingDirection(event.currentTarget));
    const next = rove(key === "ArrowRight" ? "ArrowDown" : key === "ArrowLeft" ? "ArrowUp" : key, all.length, index);
    if (next === null) return;
    event.preventDefault();
    const buttons = event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
    buttons[next]?.focus();
    pick(all[next]!.value);
  };

  // A link row whose page is none of its choices (a period chosen under a More menu) draws no thumb.
  if (options.some(option => typeof option !== "string" && "href" in option && option.href !== undefined)) {
    return (
      <div ref={row} role="group" aria-label={label} className={cx("fx-seg", flat && "fx-seg-line", size === "sm" && "fx-seg-sm", className)} style={{ "--fx-seg-count": all.length, "--fx-seg-index": index } as CSSProperties}>
        {!flat && all.some((o) => o.value === value) && <span className="fx-seg-thumb" aria-hidden="true" />}
        {options.map(option => {
          const item = typeof option === "string" ? { value: option, label: option } as SegNorm : option as SegNorm;
          const content = <>{item.icon}{item.label}{item.hint !== undefined ? <span className="fx-seg-hint">{item.hint}</span> : null}</>;
          const to = item.href;
          // The router's link, so a period or a view changes without reloading the document.
          return to !== undefined
            ? <Link key={item.value} href={to} scroll={false} title={item.title} aria-current={item.value === value ? current : undefined} aria-busy={item.value === asked || undefined} className="fx-seg-item" onClick={(event) => { if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0 && item.value !== settled) setAsked(item.value); }}>{content}</Link>
            : <button key={item.value} type="button" aria-pressed={item.value === value} className="fx-seg-item" onClick={() => pick(item.value)}>{content}</button>;
        })}
      </div>
    );
  }

  return (
    <div
      ref={row}
      role="radiogroup"
      aria-label={label}
      className={cx("fx-seg", size === "sm" && "fx-seg-sm", className)}
      style={{ "--fx-seg-count": all.length, "--fx-seg-index": index } as CSSProperties}
      onKeyDown={keyDown}
    >
      {name ? <input ref={hidden} type="hidden" name={name} value={value} /> : null}
      {/* A value none of the options holds checks none and draws no thumb; the first option keeps the tab stop. */}
      {picked >= 0 ? <span className="fx-seg-thumb" aria-hidden="true" /> : null}
      {all.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={i === picked}
          tabIndex={i === tabStop ? 0 : -1}
          className="fx-seg-item"
          onClick={() => pick(o.value)}
        >
          {o.icon}
          {o.label}
          {o.hint !== undefined ? <span className="fx-seg-hint">{o.hint}</span> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * One facet of a `FilterMenu`. `anyLabel: null` marks a facet that always holds a value (a period): it cannot be
 * pressed off and never shows as a removable token.
 */
export interface FilterFacet {
  /** Form field name, and the key in FilterMenu's `value`. */
  name: string;
  /** Facet name displayed in the panel and active token. */
  label: string;
  /** Choices offered by this facet. */
  options: readonly FilterOption[];
  /** Label for the clear choice; null makes the facet non-clearable. */
  anyLabel?: string | null;
  /** Whether the panel's one search reaches this facet. Unset: past twelve options. */
  search?: boolean;
  /** Lets several options hold at once; the value joins them with commas, so no option value may contain one. */
  multiple?: boolean;
  /**
   * `chips` lays every option out to press; `list` draws compact rows in a scroll of their own. Unset is chips up to
   * twelve options, a list past that.
   */
  layout?: "chips" | "list";
  /**
   * A value typed under the facet's chips: `text` sent as typed; `number` or `date` sent as `from..to` with either
   * end blank. `units` puts a choice of one ahead of the range, sent as `USD:from..to`.
   */
  entry?: {
  /** Text input or number/date range entry, according to the facet data. */
  kind: "text" | "number" | "date";
  /** Optional unit choices prefixed to the posted range, such as USD:from..to. */
  units?: readonly string[];
};
}

/** A typed facet's value as its boxes start: the unit, then the range's two ends (or the text). */
function readEntry(entry: NonNullable<FilterFacet["entry"]>, value: string) {
  if (entry.kind === "text") return { unit: "", from: value === "-" ? "" : value, to: "" };
  const unit = entry.units?.length ? (/^([A-Za-z]{3})(?::|$)/.exec(value)?.[1]?.toUpperCase() ?? entry.units[0]!) : "";
  const rest = entry.units?.length ? value.replace(/^[A-Za-z]{3}:?/, "") : value;
  const [from = "", to] = rest.split("..");
  // A lone value is both ends of a day or a number, and the low end of an amount ("USD:1000" is 1 000 or more).
  return { unit, from: from === "-" ? "" : from, to: to ?? (entry.units?.length ? "" : from === "-" ? "" : from) };
}

/** The boxes a typed facet sets its value from; Enter or Apply sets it. */
function FacetEntry({ facet, value, onApply }: { facet: FilterFacet; value: string; onApply: (value: string) => void }) {
  const m = useLocale().messages.filter;
  const entry = facet.entry!;
  const held = readEntry(entry, value);
  const [unit, setUnit] = useState(held.unit);
  const [from, setFrom] = useState(held.from);
  const [to, setTo] = useState(held.to);
  const range = entry.kind !== "text";
  const ready = range ? Boolean(from.trim() || to.trim()) : Boolean(from.trim());
  const apply = () => {
    if (!ready) return;
    onApply(range ? `${entry.units?.length ? `${unit}:` : ""}${from.trim()}..${to.trim()}` : from.trim());
  };
  const type = entry.kind === "date" ? "date" : "text";
  const box = (label: string, v: string, set: (v: string) => void) => (
    <input
      className="fx-input fx-input-sm"
      type={type}
      inputMode={entry.kind === "number" ? "decimal" : undefined}
      value={v}
      onChange={(e) => set(e.target.value)}
      placeholder={label}
      aria-label={m.entryField(facet.label, label)}
      autoComplete="off"
    />
  );
  return (
    // Not a form: the menu sits inside the list's own GET form.
    <div
      className="fx-filter-entry"
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        apply();
      }}
    >
      {entry.units && entry.units.length > 1 ? (
        <select className="fx-input fx-input-sm" value={unit} onChange={(e) => setUnit(e.target.value)} aria-label={m.currency(facet.label)}>
          {entry.units.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      ) : entry.units?.length ? (
        <span className="fx-filter-chip-hint">{unit}</span>
      ) : null}
      {box(range ? m.from : m.contains, from, setFrom)}
      {range ? box(m.to, to, setTo) : null}
      <button type="button" className="fx-filter-chip" disabled={!ready} onClick={apply}>
        {m.apply}
      </button>
    </div>
  );
}

export interface FilterMenuProps {
  /** Filter facets in panel order. */
  facets: readonly FilterFacet[];
  /** Controlled values keyed by facet name. */
  value?: Readonly<Record<string, string>>;
  /** Values used when uncontrolled; later changes are followed after navigation. */
  defaultValue?: Readonly<Record<string, string>>;
  /** Called with the complete next map of facet values. */
  onValueChange?: (value: Record<string, string>) => void;
  /** Render one hidden input per facet, for a GET form. */
  fields?: boolean;
  /** Submit the enclosing form on every change (implies `fields`). */
  submitOnChange?: boolean;
  /** The button's word. Defaults to messages.filter.filter, "Filter" in English. */
  label?: string;
  /** The reset in the panel's foot. Defaults to messages.filter.clearAll, "Clear all" in English. */
  clearLabel?: string;
  /** Control size register; defaults to "default". */
  size?: "default" | "sm";
  /** Disables user interaction. */
  disabled?: boolean;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
  /** Override Clear all when it also resets filters outside the panel, such as a Mine toggle. */
  onClear?: () => void;
  /** A bare key that opens the panel at once, unless the caret is in a field or a modal is open. */
  shortcut?: string;
  /** Which edge of the Filter button the panel lines up with: "start" (the default) or "end", for a button at the end of its row, so the panel ends at its column. */
  align?: "start" | "end";
}

const pickValues = (facets: readonly FilterFacet[], from?: Readonly<Record<string, string>>) =>
  Object.fromEntries(facets.map((f) => [f.name, from?.[f.name] ?? ""]));

/** A multiple facet's held options, in the facet's own order, from its comma-joined value. */
export function facetChoices(facet: FilterFacet, value: string): string[] {
  if (!facet.multiple) return value ? [value] : [];
  const held = new Set(value.split(",").filter(Boolean));
  return facet.options.map(norm).map((o) => o.value).filter((v) => held.has(v));
}

/** The value after pressing `option`: a single facet takes it (or clears when it already held it), a multiple one toggles it. */
export function pressFacet(facet: FilterFacet, value: string, option: string): string {
  if (!facet.multiple) return value === option ? (facet.anyLabel === null ? value : "") : option;
  const held = facetChoices(facet, value);
  const next = held.includes(option) ? held.filter((v) => v !== option) : [...held, option];
  return facetChoices(facet, next.join(",")).join(",");
}

/**
 * The suite's filter bar: one Filter button in place of a row of dropdowns.
 *
 * A row of five pills each hiding a list of words asked for five presses to
 * learn what a list could be narrowed by. The button opens one panel with
 * every facet laid out as chips, every option in sight, the chosen one
 * filled, and a press toggles it without closing, so narrowing by owner and
 * then stage is two presses, not four. What narrows the list stays in view
 * outside the panel as tokens (`Owner  Dana Reyes ×`), so a short list still
 * explains itself, and the × clears one facet without opening anything.
 *
 * A facet past twelve options (spaces, people) is a wall as chips, so it
 * draws as a list of compact rows instead (`layout` forces either). The panel
 * has one search, fuzzy like the palette's, with a toggle per area it reaches.
 *
 * Same two idioms as `FilterPicker`: `fields`/`submitOnChange` for a GET form
 * (a hidden input per facet, `""` when cleared, so `name=` still submits), or
 * `value` + `onValueChange` for a client list. In a form it follows the
 * page's `defaultValue` as it changes rather than asking to be re-keyed, so
 * the panel stays open while the list re-renders under it.
 */
export function FilterMenu({
  facets,
  value,
  defaultValue,
  onValueChange,
  fields,
  submitOnChange,
  label: ownLabel,
  clearLabel: ownClearLabel,
  size = "default",
  disabled,
  className,
  onClear,
  shortcut,
  align = "start",
}: FilterMenuProps) {
  const m = useLocale().messages.filter;
  const label = ownLabel ?? m.filter;
  const clearLabel = ownClearLabel ?? m.clearAll;
  const controlled = value;
  const incoming = JSON.stringify(pickValues(facets, defaultValue));
  const [own, setOwn] = useState<Record<string, string>>(() => JSON.parse(incoming));
  const [seen, setSeen] = useState(incoming);
  if (seen !== incoming) {
    // The page navigated (back button, a link elsewhere on it): follow it.
    setSeen(incoming);
    setOwn(JSON.parse(incoming));
  }
  const values = controlled ? pickValues(facets, controlled) : own;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Which areas the one search reaches; every one until a scope is pressed off.
  const [off, setOff] = useState<Record<string, boolean>>({});
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const panelId = useId();

  useKeydown((event) => {
    if (event.key !== shortcut || event.metaKey || event.ctrlKey || event.altKey) return;
    // Never while the caret is in a field, or typing a title would open this instead.
    const el = document.activeElement;
    if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    event.preventDefault();
    setOpen(true);
  }, { enabled: Boolean(shortcut) && !disabled });

  const clearable = (f: FilterFacet) => f.anyLabel !== null;
  const activeFacets = facets.filter((f) => clearable(f) && values[f.name] !== "");
  const withHidden = fields || submitOnChange;

  const commit = (next: Record<string, string>) => {
    if (!controlled) setOwn(next);
    onValueChange?.(next);
    if (submitOnChange) {
      // The DOM has to hold the new values before the form reads them.
      let form: HTMLFormElement | null = null;
      for (const f of facets) {
        const input = inputs.current[f.name];
        if (!input) continue;
        input.value = next[f.name] ?? "";
        form ??= input.form;
      }
      form?.requestSubmit();
    }
  };

  const set = (name: string, value: string) => {
    if (values[name] === value) return;
    commit({ ...values, [name]: value });
  };

  const press = (f: FilterFacet, value: string) => set(f.name, pressFacet(f, values[f.name] ?? "", value));

  const findable = facets.filter((f) => f.search ?? f.options.length > 12);
  const scoped = findable.filter((f) => !off[f.name]);
  const q = query.trim();

  // Down from the search enters the first row or chip, Enter there takes the first match, Up off the first row goes
  // back. Enter and Space on a row are the button's own.
  const panelKeys = (event: KeyboardEvent<HTMLElement>) => {
    const panel = event.currentTarget;
    const find = panel.querySelector<HTMLInputElement>(".fx-filter-search");
    const first = panel.querySelector<HTMLElement>('.fx-filter-facet [role="option"], .fx-filter-facet .fx-filter-chip');
    if (find && event.target === find) {
      if (event.key === "Enter") {
        // Never the enclosing form's submit: in a GET form that would drop the panel.
        event.preventDefault();
        if (q) first?.click();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        first?.focus();
      }
      return;
    }
    const list = (event.target as HTMLElement).closest('[role="listbox"]');
    if (!list) return;
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = options.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowUp" && at === 0 && find && options[0] === first) {
      event.preventDefault();
      find.focus();
      return;
    }
    const next = rove(event.key, options.length, at, false);
    if (next === null) return;
    event.preventDefault();
    options[next]?.focus();
  };

  const sm = size === "sm";

  return (
    <span className={cx("fx-filter-menu", className)}>
      {withHidden
        ? facets.map((f) => (
            <input
              key={f.name}
              ref={(el) => {
                inputs.current[f.name] = el;
              }}
              type="hidden"
              name={f.name}
              value={values[f.name] ?? ""}
            />
          ))
        : null}
      <span className={cx("fx-filter", sm && "fx-filter-sm")}>
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) {
              setQuery("");
              setOff({});
            }
          }}
        >
          <PopoverTrigger
            className="fx-filter-trigger"
            disabled={disabled}
            aria-label={activeFacets.length ? m.activeCount(label, activeFacets.length) : label}
            title={shortcut ? `${label}  ( ${shortcut} )` : undefined}
          >
            <svg className="fx-filter-funnel" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 3.5h11M4.5 8h7M6.5 12.5h3" />
            </svg>
            <span className="fx-filter-button-label">{label}</span>
            {/* The space makes the drawn text read "Filter 2", which the name starts with (WCAG 2.5.3); flex draws no gap for it. */}
            {activeFacets.length ? <>{" "}<span className="fx-filter-count">{activeFacets.length}</span></> : null}
          </PopoverTrigger>
          <PopoverContent id={panelId} className="fx-filter-panel fx-filter-sheet" align={align} aria-label={label} onKeyDown={panelKeys}>
            {findable.length ? (
              <div className="fx-filter-findbar">
                <span className="fx-filter-find">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="7" cy="7" r="4.25" />
                    <path d="M10.25 10.25l3 3" />
                  </svg>
                  <input
                    className="fx-filter-search"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={findable.length === 1 ? m.find(findable[0]!.label) : m.findAll}
                    aria-label={findable.length === 1 ? m.find(findable[0]!.label) : m.findAll}
                    data-autofocus=""
                    autoComplete="off"
                    spellCheck={false}
                  />
                </span>
                {findable.length > 1 ? (
                  <div className="fx-filter-scopes" role="group" aria-label={m.searchIn}>
                    {findable.map((f) => (
                      <button
                        key={f.name}
                        type="button"
                        className="fx-filter-scope"
                        aria-pressed={!off[f.name]}
                        // The last area in scope stays in: a search that reaches nothing is no search.
                        onClick={() => !(scoped.length === 1 && !off[f.name]) && setOff((prev) => ({ ...prev, [f.name]: !prev[f.name] }))}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
            {facets.map((f, i) => {
              const all = f.options.map(norm);
              const list = (f.layout ?? (all.length > 12 ? "list" : "chips")) === "list";
              // While a query is typed the panel is its results: the areas in scope, each fuzzy, best match first.
              const searching = Boolean(q) && scoped.includes(f);
              if (q && !searching) return null;
              const shown = searching ? rankFuzzy(q, all, (o) => [o.label]) : all;
              if (searching && shown.length === 0) return null;
              const headId = `${panelId}-${i}`;
              const on = (o: Norm) => (f.multiple ? facetChoices(f, values[f.name] ?? "").includes(o.value) : values[f.name] === o.value);
              const inner = (o: Norm) => (
                <>
                  {o.avatar ? <Avatar name={typeof o.avatar === "string" ? o.avatar : o.label} size="xs" /> : o.icon}
                  <span className={list ? "fx-filter-option-label" : "fx-filter-chip-label"}>
                    <Highlight text={o.label} query={searching ? q : ""} />
                  </span>
                  {o.hint !== undefined ? <span className={list ? "fx-filter-option-hint" : "fx-filter-chip-hint"}>{o.hint}</span> : null}
                </>
              );
              return (
                <section key={f.name} className="fx-filter-facet" aria-labelledby={headId}>
                  <div className="fx-filter-facet-head">
                    <span id={headId} className="fx-filter-facet-label">
                      {f.label}
                    </span>
                    {clearable(f) && values[f.name] ? (
                      <button type="button" className="fx-filter-facet-clear" onClick={() => set(f.name, "")}>
                        {f.anyLabel ?? m.anyOption(f.label)}
                      </button>
                    ) : null}
                  </div>
                  {list ? (
                    <div className="fx-filter-list" role="listbox" aria-labelledby={headId} aria-multiselectable={f.multiple || undefined}>
                      {shown.map((o, j) => (
                        <button
                          key={o.value}
                          type="button"
                          role="option"
                          aria-selected={on(o)}
                          className="fx-filter-option"
                          data-autofocus={i === 0 && j === 0 && !findable.length ? "" : undefined}
                          onClick={() => press(f, o.value)}
                        >
                          <svg className="fx-filter-check" viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M3.5 8.5l3 3 6-7" />
                          </svg>
                          {inner(o)}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="fx-filter-chips" role="group" aria-labelledby={headId}>
                      {shown.map((o, j) => (
                        <button
                          key={o.value}
                          type="button"
                          className="fx-filter-chip"
                          aria-pressed={on(o)}
                          data-autofocus={i === 0 && j === 0 && !findable.length ? "" : undefined}
                          onClick={() => press(f, o.value)}
                        >
                          {inner(o)}
                        </button>
                      ))}
                    </div>
                  )}
                  {f.entry && !q ? <FacetEntry key={values[f.name]} facet={f} value={values[f.name] ?? ""} onApply={(v) => set(f.name, v)} /> : null}
                </section>
              );
            })}
            {q && !scoped.some((f) => f.options.some((o) => matchFields(q, [norm(o).label]))) ? (
              <p className="fx-filter-empty">{m.nothingMatches(q)}</p>
            ) : null}
            {activeFacets.length ? (
              <div className="fx-filter-foot">
                <button
                  type="button"
                  className="fx-filter-facet-clear"
                  onClick={() => (onClear ? onClear() : commit({ ...values, ...Object.fromEntries(activeFacets.map((f) => [f.name, ""])) }))}
                >
                  {clearLabel}
                </button>
              </div>
            ) : null}
          </PopoverContent>
        </Popover>
      </span>
      {activeFacets.map((f) => {
        const current = f.options.map(norm).find((o) => o.value === values[f.name]);
        const several = f.multiple ? facetChoices(f, values[f.name] ?? "").map((v) => f.options.map(norm).find((o) => o.value === v)?.label ?? v) : [];
        return (
          <span key={f.name} className={cx("fx-filter", sm && "fx-filter-sm")} data-active="">
            <button
              type="button"
              className="fx-filter-trigger"
              disabled={disabled}
              aria-controls={open ? panelId : undefined}
              onClick={() => setOpen(true)}
            >
              <span className="fx-filter-label">{f.label}</span>
              <span className="fx-filter-value">
                {current?.avatar ? <Avatar name={typeof current.avatar === "string" ? current.avatar : current.label} size="xs" /> : null}
                {f.multiple ? (several.length > 2 ? m.andMore(several[0] ?? "", several.length - 1) : m.list(several)) : current?.label ?? values[f.name]}
              </span>
            </button>
            <button
              type="button"
              className="fx-filter-clear"
              aria-label={m.clear(f.label)}
              disabled={disabled}
              onClick={() => set(f.name, "")}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
              </svg>
            </button>
          </span>
        );
      })}
    </span>
  );
}
