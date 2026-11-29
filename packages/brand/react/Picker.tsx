"use client";

import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";
import { rankFuzzy } from "./fuzzy";
import { Highlight } from "./Highlight";
import { useLocale } from "./locale";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover";

/** One row of a Picker. */
export interface PickerOption<T extends string = string> {
  /** Stable value reported on selection. */
  value: T;
  /** Visible name, and what a search matches. */
  label: string;
  /** The half a native option cannot draw: a colour mark, a dot, an icon. */
  mark?: ReactNode;
  /** Dimmed secondary text, right-aligned; a search matches it too. */
  hint?: string;
  /** Unselectable. Say why in `disabledReason`: a greyed row with no reason reads as a bug. */
  disabled?: boolean;
  /** Why the row cannot be chosen; shown as its tooltip. */
  disabledReason?: string;
}

export interface PickerProps<T extends string = string> {
  /** Lands on the trigger so a Field label's `htmlFor` has something real to point at. */
  id?: string;
  /** Selected value. */
  value: T;
  /** Called with the chosen value (`""` for the clear row). */
  onValueChange: (value: T) => void;
  /** Rows in display order. */
  options: readonly PickerOption<T>[];
  /** Adds a fuzzy search box; for lists that grow with the data, not for six known options. */
  search?: boolean;
  /** Search box placeholder and name; defaults to the locale's. */
  searchPlaceholder?: string;
  /** Message when nothing matches. */
  emptyText?: string;
  /** An explicit "none" row that selects `""`. */
  clearLabel?: string;
  /** Show a fetching state in the empty line, for options supplied by `onSearchChange`. */
  loading?: boolean;
  /** Called as the user types so the caller can widen `options` beyond the first set. */
  onSearchChange?: (query: string) => void;
  /** Trigger text while nothing is chosen. */
  placeholder?: string;
  /** Disables user interaction. */
  disabled?: boolean;
  /**
   * Draw the value itself as the control (a stage badge, an avatar on a board
   * row) instead of a field, so the thing you read is the thing you press.
   */
  trigger?: ReactNode;
  /** Additional CSS classes on the trigger. */
  className?: string;
  /** Told when the list opens or closes, for options fetched on open. */
  onOpenChange?: (open: boolean) => void;
  /** Accessible name of the trigger and the list. */
  "aria-label"?: string;
  /** IDs of the hint and error a Field points at. */
  "aria-describedby"?: string;
  /** Marks the trigger invalid, for a Field with an error. */
  "aria-invalid"?: boolean;
}

/** The most rows drawn at once: typing narrows rather than scrolling for ever. */
const WINDOW = 50;

/**
 * A list picker in a popover, with what a native select cannot do: rows that
 * draw a mark, a hint and a reason for being disabled, an optional fuzzy
 * search, and a trigger that is the value itself. `SearchSelect` stays the
 * choice where a native `<select>` must keep posting with a form.
 */
export function Picker<T extends string = string>({
  id,
  value,
  onValueChange,
  options,
  search = false,
  searchPlaceholder,
  emptyText,
  clearLabel,
  loading,
  onSearchChange,
  placeholder,
  disabled,
  trigger,
  className,
  onOpenChange,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: PickerProps<T>) {
  const m = useLocale().messages.pickers;
  const [open, setOpenState] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const setOpen = (next: boolean) => {
    if (disabled) return;
    setOpenState(next);
    onOpenChange?.(next);
  };

  const all = useMemo(() => (clearLabel ? [{ value: "" as T, label: clearLabel } as PickerOption<T>, ...options] : options), [clearLabel, options]);
  const q = query.trim();
  const matches = useMemo(() => (q ? rankFuzzy(q, all, (o) => [o.label, o.hint ?? ""]) : all), [q, all]);
  const shown = matches.slice(0, WINDOW);
  const overflow = matches.length - shown.length;
  const selected = options.find((o) => o.value === value);

  // Opening starts on the chosen row with no inherited search.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(Math.max(0, all.findIndex((o) => o.value === value)));
    // `all` is left out on purpose: this runs on open, not whenever the array is rebuilt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, value]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const pick = (option: PickerOption<T> | undefined) => {
    if (!option || option.disabled) return;
    onValueChange(option.value);
    setOpen(false);
  };

  // Steps over unselectable rows rather than parking where Enter does nothing.
  const step = (from: number, delta: number) => {
    const n = shown.length;
    for (let i = 1; i <= n; i++) {
      const next = (((from + delta * i) % n) + n) % n;
      if (!shown[next]?.disabled) return next;
    }
    return from;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!shown.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => step(i, event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Home" || event.key === "End") {
      if (event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : shown.length - 1);
    } else if (event.key === "Enter" || (event.key === " " && !search)) {
      event.preventDefault();
      pick(shown[active]);
    }
  };

  const name = searchPlaceholder ?? m.searchPlaceholder;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        id={id}
        disabled={disabled}
        // A bare trigger has no text of its own to name it, so the name says what is chosen.
        aria-label={trigger && ariaLabel && selected ? `${ariaLabel}: ${selected.label}` : ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        className={cx(trigger ? "fx-picker-bare" : "fx-select fx-select-trigger", className)}
      >
        {trigger ?? (
          <>
            <span className="fx-select-value" data-placeholder={selected ? undefined : ""}>
              {selected ? <>{selected.mark}{selected.label}</> : placeholder || " "}
            </span>
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        align={trigger ? "end" : "start"}
        className="fx-filter-panel fx-select-panel fx-picker-panel"
        onKeyDown={onKeyDown}
        onClick={(event) => event.preventDefault()}
      >
        {search ? (
          <input
            className="fx-filter-search"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              onSearchChange?.(event.target.value);
            }}
            placeholder={name}
            aria-label={name}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={shown.length ? `${listId}-${active}` : undefined}
            data-autofocus=""
            autoComplete="off"
            spellCheck={false}
          />
        ) : null}
        <div
          id={listId}
          role="listbox"
          className="fx-select-list"
          aria-label={ariaLabel ?? m.options}
          aria-activedescendant={!search && shown.length ? `${listId}-${active}` : undefined}
          tabIndex={search ? -1 : 0}
          data-autofocus={search ? undefined : ""}
        >
          {shown.map((o, i) => (
            <div
              key={o.value || "\u0000none"}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              data-active={i === active ? "" : undefined}
              title={o.disabled ? o.disabledReason : undefined}
              className="fx-filter-option"
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => i !== active && !o.disabled && setActive(i)}
              onClick={() => pick(o)}
            >
              <svg className="fx-filter-check" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
              {o.mark}
              <span className="fx-filter-option-label">
                <Highlight text={o.label} query={q} />
              </span>
              {o.hint ? <span className="fx-filter-option-hint">{o.hint}</span> : null}
            </div>
          ))}
          {shown.length === 0 ? <p className="fx-filter-empty" role="status">{loading ? m.findingOptions : emptyText ?? (q ? m.nothingMatches(q) : m.noOptions)}</p> : null}
          {overflow > 0 ? <p className="fx-filter-empty">{m.moreOptions(overflow)}</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
