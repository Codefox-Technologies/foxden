"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { useField } from './Form';
import { onFormReset } from './form-reset';
import { useDebounced } from './use-debounced';
import { place } from './overlay';
import { useLocale } from './locale';
import { PICKERS_MESSAGES, type PickersMessages } from './messages/pickers';
import { choosingAnnouncement, comboboxKey, filterOptions, latestRequest, type ComboboxOption } from './combobox-state';
import type { ControlSize } from './vocabulary';
export type { ComboboxOption } from './combobox-state';
export type LoadOptions = (query: string, signal: AbortSignal) => Promise<readonly ComboboxOption[]>;

/** A field-driven listbox, promoted from the suite record and mention pickers.
 * Values are stable ids; labels and details are presentation. Async work is
 * invalidated as soon as the query changes, including during the debounce gap.
 */
export function useChoosingOptions(query: string, open: boolean, options: readonly ComboboxOption[], loadOptions?: LoadOptions, debounce = 250, allowCustom = false) {
  const settled = useDebounced(query, debounce);
  const m = useLocale().messages.pickers;
  const gate = useRef(latestRequest());
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ query: string; options: readonly ComboboxOption[]; status: 'loading' | 'ready' | 'error' }>({ query: '', options: [], status: 'loading' });
  useEffect(() => { gate.current.invalidate(); }, [query, open, loadOptions]);
  useEffect(() => {
    if (!loadOptions || !open || query !== settled) return;
    const ticket = gate.current.begin();
    const controller = new AbortController();
    setResult({ query, options: [], status: 'loading' });
    Promise.resolve().then(() => loadOptions(query, controller.signal)).then(found => {
      if (gate.current.isCurrent(ticket)) setResult({ query, options: found, status: 'ready' });
    }, () => {
      if (gate.current.isCurrent(ticket)) setResult({ query, options: [], status: 'error' });
    });
    return () => { controller.abort(); gate.current.invalidate(); };
  }, [query, settled, open, loadOptions, retry]);
  const status = !loadOptions ? 'ready' : query !== settled || result.query !== query ? 'loading' : result.status;
  // The server owns ranking. Local choices use the same label/detail filter.
  const shown = loadOptions ? filterOptions(status === 'ready' ? result.options : [], '', false) : filterOptions(options, query);
  const custom = allowCustom && status === 'ready' ? filterOptions(loadOptions ? [...options, ...shown] : options, query, true, m).find(o => o.custom) : undefined;
  return { options: custom ? [...shown, custom] : shown, status, retry: () => setRetry(n => n + 1) };
}

/** The same top-layer option surface for one value, tokens and mentions.
 * It never takes focus from its field. Retry remains a real keyboard target.
 */
export function ChoosingList({ id, label, labelledBy, anchor, options, active, selected = [], onPick, onActive, status = 'ready', retry, emptyText, renderOption, point, announce = true } : {
  /** Listbox ID used to derive each option ID. */
  id: string;
  /** Accessible name of the listbox; omit it when labelledBy names the list. */
  label?: string;
  /** ID of the element naming the listbox, such as a Field's label, when there is no label text. */
  labelledBy?: string;
  /** Element whose bounds position the option surface. */
  anchor: RefObject<HTMLElement | null>;
  /** Filtered options in display order. */
  options: readonly ComboboxOption[];
  /** Zero-based index of the highlighted option. */
  active: number;
  /** Selected option values; defaults to an empty array. */
  selected?: readonly string[];
  /** Called with an enabled option when it is clicked. */
  onPick: (option: ComboboxOption) => void;
  /** Called with an enabled option index on pointer movement. */
  onActive: (index: number) => void;
  /** Async loading state; defaults to "ready". */
  status?: 'loading' | 'ready' | 'error';
  /** Called when Retry is pressed after an async error. */
  retry?: () => void;
  /** Message when no options match; defaults to "No matches found.". */
  emptyText?: string;
  /** Custom option body; otherwise draws its label and detail. */
  renderOption?: (option: ComboboxOption) => ReactNode;
  /** Optional positioning point relative to the anchor, in CSS pixels. */
  point?: {
  /** Horizontal offset from the anchor left edge in CSS pixels. */
  left: number;
  /** Vertical offset from the anchor top edge in CSS pixels. */
  top: number;
};
  /** Gives the loading, empty and error lines a status role of their own; false when the field keeps an always-mounted status, as Combobox does. Defaults to true. */
  announce?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const m = useLocale().messages.pickers;
  // The highlighted option is drawn as focus when the keys put it there and as hover when the
  // pointer did, so a pointer resting on the list does not wear the keyboard's ring.
  const [byPointer, setByPointer] = useState(false);
  useEffect(() => {
    const field = anchor.current;
    if (!field) return;
    const keys = () => setByPointer(false);
    field.addEventListener('keydown', keys);
    return () => field.removeEventListener('keydown', keys);
  }, [anchor]);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    el.showPopover?.();
    const position = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      el.style.width = `${Math.min(Math.max(rect.width, 240), window.innerWidth - 16)}px`;
      const target = point ? { left: rect.left + point.left, right: rect.left + point.left, top: rect.top + point.top, bottom: rect.top + point.top, width: 0, height: 0 } : rect;
      const p = place(target, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, { offset: 6 });
      el.style.left = `${p.left}px`; el.style.top = `${p.top}px`;
    };
    position();
    const observer = new ResizeObserver(position); observer.observe(el);
    window.addEventListener('scroll', position, true); window.addEventListener('resize', position);
    return () => { observer.disconnect(); window.removeEventListener('scroll', position, true); window.removeEventListener('resize', position); el.hidePopover?.(); };
  }, [anchor, point?.left, point?.top]);
  useEffect(() => { document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' }); }, [active, id]);
  return <div ref={panel} popover="manual" className="fx-choosing-popup" onMouseDown={event => event.preventDefault()}>
    <ul id={id} role="listbox" aria-label={label} aria-labelledby={labelledBy} aria-busy={status === 'loading'} className="fx-choosing-list">
      {options.map((option, index) => <li id={`${id}-${index}`} key={option.value} role="option" aria-selected={selected.includes(option.value)} aria-disabled={option.disabled || undefined} data-active={index === active ? byPointer ? 'pointer' : 'keys' : undefined} className="fx-choosing-option" onMouseMove={() => { if (option.disabled) return; setByPointer(true); if (index !== active) onActive(index); }} onClick={() => !option.disabled && onPick(option)}>
        <span className="fx-choosing-option-body">{renderOption?.(option) ?? <><span>{option.label}</span>{option.detail && <small>{option.detail}</small>}</>}</span>
        {selected.includes(option.value) && <Icon name="check" />}
      </li>)}
    </ul>
    {status === 'loading' && <p className="fx-choosing-message" role={announce ? 'status' : undefined}>{m.findingOptions}</p>}
    {status === 'error' && <div className="fx-choosing-message" role={announce ? 'status' : undefined}>{m.loadFailed} <button type="button" className="fx-btn fx-btn-sm" onClick={retry}>{m.retry}</button></div>}
    {status === 'ready' && !options.length && <p className="fx-choosing-message" role={announce ? 'status' : undefined}>{emptyText ?? m.noMatches}</p>}
  </div>;
}

/** What names a choosing field's list and clear button: its own label, or else
 * (inside a Field) the Field's label by reference, read after the word "Clear". */
export function choosingName(label: string | undefined, ariaLabel: string | undefined, labelledBy: string | undefined, id: string, words: Pick<PickersMessages, 'clear' | 'clearValue'> = PICKERS_MESSAGES) {
  const text = label ?? ariaLabel;
  if (text !== undefined || !labelledBy) return { list: { label: text }, clear: { 'aria-label': text === undefined ? words.clear : words.clearValue(text) } };
  return { list: { labelledBy }, clear: { id: `${id}-clear`, 'aria-label': words.clear, 'aria-labelledby': `${id}-clear ${labelledBy}` } };
}

export interface ComboboxProps extends Omit<ComponentProps<'input'>, 'size' | 'value' | 'defaultValue' | 'children'> {
  /** Visible label naming the control. Inside a Field, leave it out: the Field's label names the control, its list and its clear button. */
  label?: string;
  /** Controlled selected option ID, distinct from the displayed search text. */
  value?: string;
  /** Initial selected option ID; defaults to an empty string. */
  defaultValue?: string;
  /** Called with the next selected value after a user change. */
  onValueChange?: (value: string) => void;
  /** Local choices; defaults to an empty array. */
  options?: readonly ComboboxOption[];
  /** Async search returning ranked options; receives an abort signal for stale requests. */
  loadOptions?: LoadOptions;
  /** Delay after typing before async search, in milliseconds; defaults to 250. */
  debounce?: number;
  /** Offers the typed text as a custom value when it is not an existing choice. */
  allowCustom?: boolean;
  /** Custom option body; otherwise draws its label and detail. */
  renderOption?: (option: ComboboxOption) => ReactNode;
  /** Message when no options match; defaults to "No matches found.". */
  emptyText?: string;
  /** Shows a clear button when a value is selected; defaults to true. */
  clearable?: boolean;
  /** Control size register; defaults to "default". */
  size?: ControlSize;
  /** Starts with the option surface open; defaults to false. */
  defaultOpen?: boolean;
}
const EMPTY: readonly ComboboxOption[] = [];
/** Selects a stable value through a searchable field with local or abortable async choices.
 * Nothing is highlighted until the user moves through the list or types, so a bare Enter
 * never picks a value nobody chose: it is left for the form. Escape closes the list or
 * reverts typed text, and otherwise belongs to whatever holds the field (a dialog). The
 * list's count, loading and failure are said by one status that is always mounted. */
export function Combobox({ label, value: controlled, defaultValue = '', onValueChange, options = EMPTY, loadOptions, debounce, allowCustom, renderOption, emptyText, clearable = true, size = 'default', defaultOpen = false, name, form, className, id: suppliedId, ref, disabled: suppliedDisabled, readOnly, required: suppliedRequired, onChange, onKeyDown, onFocus, onBlur, onClick, ...props }: ComboboxProps) {
  const field = useField(); const auto = useId(); const id = suppliedId ?? field.id ?? auto; const listId = `${id}-options`;
  const m = useLocale().messages.pickers;
  const disabled = suppliedDisabled ?? field.disabled; const required = suppliedRequired ?? field.required;
  const input = useRef<HTMLInputElement>(null); const root = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState(defaultValue); const value = controlled ?? own;
  const [picked, setPicked] = useState<ComboboxOption>();
  const [query, setQuery] = useState<string | null>(null); const [open, setOpen] = useState(defaultOpen); const [active, setActive] = useState(-1);
  // Typed text highlights its first match, so Enter takes what the user just asked for.
  const [typed, setTyped] = useState(false);
  const live = open && !disabled && !readOnly;
  const shown = useChoosingOptions(query ?? '', live, options, loadOptions, debounce, allowCustom);
  const current = options.find(o => o.value === value) ?? (picked?.value === value ? picked : undefined);
  const activeIndex = shown.options[active] && !shown.options[active]?.disabled ? active : typed && query?.trim() ? shown.options.findIndex(o => !o.disabled) : -1;
  const change = (next: string) => { if (controlled === undefined) setOwn(next); onValueChange?.(next); };
  const close = () => { setOpen(false); setQuery(null); setActive(-1); setTyped(false); };
  const pick = (option: ComboboxOption) => { setPicked(option); change(option.value); close(); input.current?.focus(); };
  const toggle = () => { if (disabled || readOnly) return; if (open) close(); else { setOpen(true); setActive(-1); setTyped(false); } input.current?.focus(); };
  useEffect(() => { input.current?.setCustomValidity(required && !value ? m.chooseOption : ''); }, [required, value, m]);
  useEffect(() => {
    const node = input.current;
    return node?.form ? onFormReset(node.form, () => { setOwn(defaultValue); setQuery(null); setOpen(false); setPicked(undefined); }) : undefined;
  }, [defaultValue, form]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
    document.addEventListener('pointerdown', outside); return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const said = live ? choosingAnnouncement(shown.status, shown.options.length, emptyText, m) : '';
  const named = choosingName(label, props['aria-label'], field.labelId ?? props['aria-labelledby'], id, m);
  return <div ref={root} className={cx('fx-choosing', className)} data-size={size} data-disabled={disabled || undefined} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) close(); }}>
    {label != null && <label className="fx-choosing-label" htmlFor={id}>{label}</label>}
    {name && <input type="hidden" name={name} form={form} value={value} disabled={disabled} />}
    <div className="fx-input-wrap" data-size={size} data-disabled={disabled || undefined} data-readonly={readOnly || undefined} data-invalid={(props['aria-invalid'] ?? field.invalid) || undefined}>
      <input {...props} id={id} ref={node => { input.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} form={form} disabled={disabled} readOnly={readOnly} required={required} className="fx-input-control" role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={live} aria-controls={live ? listId : undefined} aria-activedescendant={live && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined} aria-invalid={props['aria-invalid'] ?? field.invalid} aria-describedby={[props['aria-describedby'], field.hintId, field.errorId].filter(Boolean).join(' ') || undefined} value={query ?? current?.label ?? value}
        onFocus={onFocus} onBlur={onBlur} onClick={event => { onClick?.(event); if (!event.defaultPrevented && !disabled && !readOnly && !open) { setOpen(true); setActive(-1); setTyped(false); } }}
        onChange={event => {
          onChange?.(event); const text = event.target.value;
          setQuery(text); setActive(-1); setTyped(true); setOpen(true);
          // Emptying the field empties the value, as React Aria does: what the field shows is what it holds.
          if (!text && value) change('');
        }}
        onKeyDown={event => {
          onKeyDown?.(event); if (event.defaultPrevented || event.nativeEvent.isComposing || disabled || readOnly) return;
          if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Home', 'End'].includes(event.key) || (!open && ['Home', 'End', 'Enter'].includes(event.key))) return;
          const at = shown.options.findIndex(o => o.value === value);
          const next = comboboxKey({ open, active: activeIndex, query: query ?? '', current: value && at >= 0 ? at : undefined }, event.key, shown.options);
          // Enter with nothing highlighted closes the list and submits the form, never a choice.
          if (event.key === 'Enter' && !next.handled) { setOpen(false); return; }
          if (!next.handled) return;
          event.preventDefault();
          if (next.selected !== undefined) return pick(shown.options.find(o => o.value === next.selected)!);
          if (event.key === 'Escape') { event.stopPropagation(); return close(); }
          setOpen(next.open); setActive(next.active); setTyped(false);
        }} />
      {clearable && value && !readOnly && !disabled ? <button className="fx-choosing-clear" type="button" {...named.clear} onClick={() => { change(''); close(); input.current?.focus(); }}><Icon name="x" /></button>
        : !readOnly && <span className="fx-choosing-chevron" aria-hidden="true" onMouseDown={event => event.preventDefault()} onClick={toggle}><Icon name="chevrons-up-down" /></span>}
    </div>
    <span className="fx-sr-only" role="status" aria-live="polite" aria-atomic="true">{said}</span>
    {live && <ChoosingList id={listId} {...named.list} anchor={input} options={shown.options} active={activeIndex} selected={[value]} onPick={pick} onActive={index => { setActive(index); setTyped(false); }} status={shown.status} retry={shown.retry} emptyText={emptyText} renderOption={renderOption} announce={false} />}
  </div>;
}
