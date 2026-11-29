"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { cx } from "./cx";
import { useField } from "./Form";
import { rankFuzzy } from "./fuzzy";
import { Highlight } from "./Highlight";
import { Popover, PopoverContent, PopoverTrigger } from "./Popover";
import { useLocale } from "./locale";

/**
 * The suite's select: a native `<select>` that grows a fuzzy search box.
 *
 * The native element is always rendered and always the one that holds the
 * value, so everything written against a select keeps working untouched —
 * `name` posts with a plain form, `defaultValue`/`value`/`onChange` behave as
 * React's own, `required` still blocks a submit, and the server render is the
 * native control. After hydration, on a device with a fine pointer, a trigger
 * is drawn over it and the list opens in a popover with a search box ranked by
 * `fuzzy.ts`; a pick writes the native value and dispatches `change`, which is
 * what React's `onChange` listens for on a select.
 *
 * Two places keep the bare native control, on purpose: a coarse pointer (the
 * phone's own wheel or sheet is better than any popover), and an environment
 * with no `matchMedia` — jsdom — so product unit tests that `selectOptions` a
 * select still find one. `multiple` and `size` lists are already lists.
 *
 * Enhanced, the trigger and its panel are one field for focus: `onFocus`,
 * `onBlur` and `onKeyDown` move to them, `onBlur` fires only when focus leaves
 * both, and focusing the native select through a ref (an inline editor opening)
 * lands on the trigger — unless the select is invalid, when the focus is the
 * browser pointing a `required` bubble at it.
 *
 * The options are read from the rendered `<option>`s rather than from props,
 * so `<optgroup>`, mapped children and fragments all work. A disabled option
 * with an empty value is a placeholder: it names the empty state on the
 * trigger and is left out of the list.
 */

type Option = { value: string; label: string; group: string; disabled: boolean; placeholder: boolean };

function readOptions(select: HTMLSelectElement): Option[] {
  return [...select.options]
    .filter((o) => !o.hidden)
    .map((o) => {
      const group = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement : null;
      const disabled = o.disabled || !!group?.disabled;
      return { value: o.value, label: o.text.trim(), group: group?.label ?? "", disabled, placeholder: disabled && o.value === "" };
    });
}

const same = (a: Option[], b: Option[]) =>
  a.length === b.length &&
  a.every((o, i) => {
    const p = b[i]!;
    return o.value === p.value && o.label === p.label && o.group === p.group && o.disabled === p.disabled;
  });

const canEnhance = () => typeof window.matchMedia === "function" && !window.matchMedia("(pointer: coarse)").matches;

const valueSetter = () => Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;

export type SearchSelectProps = ComponentProps<"select"> & {
  /** `false` keeps the popover list but drops its search box. */
  search?: boolean;
  /** Draw a chevron in the trigger, for a className that does not (`.fx-select` does). */
  chevron?: boolean;
};

/** A native select enhanced with a searchable popover on devices with a fine pointer. */
export function SearchSelect({
  className,
  search = true,
  chevron = false,
  id,
  title,
  disabled,
  ref,
  onFocus,
  onBlur,
  onKeyDown,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...props
}: SearchSelectProps) {
  // Inside Form.tsx's Field, the field names, describes and marks the control as the other controls
  // there read it; outside one every value is undefined, so a legacy call renders exactly as before.
  const field = useField();
  const m = useLocale().messages.pickers;
  id = id ?? field.id;
  ariaDescribedBy = ariaDescribedBy ?? ([field.hintId, field.errorId].filter(Boolean).join(" ") || undefined);
  ariaInvalid = ariaInvalid ?? (field.invalid || undefined);
  const native = useRef<HTMLSelectElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const [enhanced, setEnhanced] = useState(false);
  const [options, setOptions] = useState<Option[]>([]);
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [width, setWidth] = useState<number>();

  const list = !!props.multiple || Number(props.size) > 1;
  useEffect(() => setEnhanced(!list && canEnhance()), [list]);

  const sync = useCallback(() => {
    const el = native.current;
    if (!el) return;
    const next = readOptions(el);
    setOptions((prev) => (same(prev, next) ? prev : next));
    setValue(el.value);
  }, []);

  // Children or a controlled value may have changed on any render; both
  // setters bail out when nothing did.
  useLayoutEffect(sync);

  useEffect(() => {
    const el = native.current;
    if (!el || !enhanced) return;
    const reset = () => setTimeout(sync);
    el.addEventListener("change", sync);
    el.form?.addEventListener("reset", reset);
    return () => {
      el.removeEventListener("change", sync);
      el.form?.removeEventListener("reset", reset);
    };
  }, [enhanced, sync]);

  const choices = useMemo(() => options.filter((o) => !o.placeholder), [options]);
  const shown = useMemo(() => rankFuzzy(query, choices, (o) => [o.label, o.group]), [query, choices]);
  const current = options.find((o) => o.value === value);

  const show = (next: boolean, typed = "") => {
    if (next) {
      setQuery(typed);
      setActive(typed ? 0 : Math.max(0, choices.findIndex((o) => o.value === value)));
      setWidth(trigger.current?.offsetWidth);
    }
    setOpen(next);
  };

  const pick = (option: Option | undefined) => {
    if (!option || option.disabled) return;
    show(false);
    const el = native.current;
    if (!el || option.value === el.value) return;
    valueSetter()?.call(el, option.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const panelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = shown.length - 1;
    const step: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: last, PageDown: active + 8, PageUp: active - 8 };
    if (event.key in step) {
      event.preventDefault();
      setActive(Math.min(last, Math.max(0, step[event.key]!)));
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(shown[active]);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  // The select's own handlers, heard on the trigger and panel instead.
  const asSelect = <E,>(event: E) => event as unknown as FocusEvent<HTMLSelectElement> & KeyboardEvent<HTMLSelectElement>;
  const inField = (node: EventTarget | null) =>
    node instanceof Node && (trigger.current?.contains(node) || !!document.getElementById(listId)?.closest(".fx-popover")?.contains(node));
  const fieldBlur = (event: FocusEvent<HTMLElement>) => {
    if (!inField(event.relatedTarget)) onBlur?.(asSelect(event));
  };

  const triggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(asSelect(event));
    if (event.defaultPrevented) return;
    if (open || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      show(true);
    } else if (search && event.key.length === 1 && /\S/.test(event.key)) {
      // Typing on the closed field starts the search with that letter.
      event.preventDefault();
      show(true, event.key);
    }
  };

  const nativeRef = useCallback(
    (node: HTMLSelectElement | null) => {
      native.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  let group = "";
  const rows = shown.map((o, i) => {
    const heading = !query && o.group && o.group !== group ? o.group : null;
    group = o.group;
    return (
      <div key={`${o.group}\u0000${o.value}\u0000${i}`} role="presentation">
        {heading ? (
          <div className="fx-select-group" role="presentation">
            {heading}
          </div>
        ) : null}
        <div
          id={`${listId}-${i}`}
          role="option"
          aria-selected={o.value === value}
          data-value={o.value}
          aria-disabled={o.disabled || undefined}
          data-active={i === active ? "" : undefined}
          className="fx-filter-option"
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={() => i !== active && setActive(i)}
          onClick={() => pick(o)}
        >
          <svg className="fx-filter-check" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
          <span className="fx-filter-option-label">
            <Highlight text={o.label} query={query} />
          </span>
          {query && o.group ? <span className="fx-filter-option-hint">{o.group}</span> : null}
        </div>
      </div>
    );
  });

  return (
    <>
      {enhanced ? (
        <Popover open={open} onOpenChange={show}>
          <PopoverTrigger
            ref={trigger}
            id={id}
            role="combobox"
            title={title}
            disabled={disabled}
            className={cx(className, "fx-select-trigger")}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            onKeyDown={triggerKeyDown}
            onFocus={(event) => {
              if (!inField(event.relatedTarget)) onFocus?.(asSelect(event));
            }}
            onBlur={fieldBlur}
          >
            <span className="fx-select-value" data-placeholder={!current || current.placeholder ? "" : undefined}>
              {current?.label || " "}
            </span>
            {chevron ? (
              <svg className="fx-select-chevron" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 6l4 4 4-4" />
              </svg>
            ) : null}
          </PopoverTrigger>
          {/* The panel is drawn inside whatever holds the trigger, often a
              <label>: a click in it would be the label's, which re-clicks the
              trigger and reopens the panel just closed (and the next click
              anywhere only closes it again). preventDefault stops the
              label's activation; nothing in the panel needs a click default. */}
          <PopoverContent className="fx-filter-panel fx-select-panel" style={{ minWidth: width }} onKeyDown={panelKeyDown} onBlur={fieldBlur} onClick={(event) => event.preventDefault()}>
            {search ? (
              <input
                className="fx-filter-search"
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onFocus={(event) => event.currentTarget.setSelectionRange(query.length, query.length)}
                placeholder={m.searchPlaceholder}
                aria-label={m.searchOptions}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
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
              {rows}
              {shown.length === 0 ? <p className="fx-filter-empty">{query ? m.nothingMatches(query) : m.noOptions}</p> : null}
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
      <select
        ref={nativeRef}
        {...props}
        id={enhanced ? undefined : id}
        title={enhanced ? undefined : title}
        disabled={disabled}
        className={enhanced ? "fx-select-native" : className}
        aria-label={enhanced ? undefined : ariaLabel}
        aria-labelledby={enhanced ? undefined : ariaLabelledBy}
        aria-describedby={enhanced ? undefined : ariaDescribedBy}
        aria-invalid={enhanced ? undefined : ariaInvalid}
        aria-hidden={enhanced || undefined}
        tabIndex={enhanced ? -1 : props.tabIndex}
        onFocus={enhanced ? (event) => event.currentTarget.validity.valid && trigger.current?.focus() : onFocus}
        onBlur={enhanced ? undefined : onBlur}
        onKeyDown={enhanced ? undefined : onKeyDown}
      />
    </>
  );
}
