"use client";

import { useEffect, useId, useRef, useState } from 'react';
import { ChoosingList, choosingName, useChoosingOptions, type ComboboxProps } from './Combobox';
import { addTag, removeTag, tagKey, comboboxKey, choosingAnnouncement, type ComboboxOption } from './combobox-state';
import { cx } from './cx';
import { Icon } from './icons';
import { useField } from './Form';
import { onFormReset } from './form-reset';
import { useLocale } from './locale';

/**
 * Tokens post one successful control per value. MultiSelect is the same field with free entry off by default. The
 * limit never prevents removing a token.
 */
export interface TagInputProps extends Omit<ComboboxProps, 'value' | 'defaultValue' | 'onValueChange' | 'clearable' | 'max'> {
  /** Controlled selected token values. */
  value?: readonly string[];
  /** Initial uncontrolled token values, restored on form reset; defaults to none. */
  defaultValue?: readonly string[];
  /** Reports the complete token list after additions or removals. */
  onValueChange?: (value: string[]) => void;
  /** Maximum selected tokens; defaults to unlimited and never prevents removing tokens. */
  max?: number;
}
const EMPTY: readonly ComboboxOption[] = [];
const NONE: readonly string[] = [];
/** Chooses multiple tokens with searchable options and free entry enabled by default. */
export function TagInput({ label, value, defaultValue, onValueChange, options = EMPTY, loadOptions, debounce, allowCustom = true, max = Infinity, name, form, size = 'default', renderOption, emptyText, defaultOpen = false, id: suppliedId, ref, className, disabled: suppliedDisabled, readOnly, required, onChange, onKeyDown, onFocus, onBlur, onClick, ...props }: TagInputProps) {
  const field = useField(); const auto = useId(); const id = suppliedId ?? field.id ?? auto; const listId = `${id}-options`;
  const m = useLocale().messages.pickers;
  const input = useRef<HTMLInputElement>(null); const root = useRef<HTMLDivElement>(null);
  const controlled = value; const defaultValues = defaultValue ?? NONE;
  const [own, setOwn] = useState(defaultValues); const values = controlled ?? own;
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [query, setQuery] = useState(''); const [open, setOpen] = useState(defaultOpen); const [active, setActive] = useState(-1);
  // As in Combobox: nothing is highlighted until the user moves or types, so a bare Enter never adds a value nobody chose.
  const [typed, setTyped] = useState(false);
  // Tokens drawn at mount are already there; only a token added after it arrives (choosing.css).
  const [arrivals, setArrivals] = useState(false);
  useEffect(() => setArrivals(true), []);
  const disabled = suppliedDisabled ?? field.disabled; const limited = values.length >= max;
  const shown = useChoosingOptions(query, open && !limited && !disabled && !readOnly, options, loadOptions, debounce, allowCustom);
  const available = shown.options.filter(o => !values.includes(o.value));
  // Nothing typed and nothing to offer: no list, rather than an empty one saying what to type over the tokens just added.
  const listed = open && !limited && !disabled && !readOnly && (query.trim() !== '' || available.length > 0 || shown.status !== 'ready');
  const index = available[active] && !available[active]?.disabled ? active : typed && query.trim() ? available.findIndex(o => !o.disabled) : -1;
  const change = (next: string[]) => { if (controlled === undefined) setOwn(next); onValueChange?.(next); };
  const pick = (option: ComboboxOption) => {
    change(addTag(values, option.value, max)); setLabels(old => ({ ...old, [option.value]: option.custom ? option.value : option.label }));
    setQuery(''); setActive(-1); setTyped(false); input.current?.focus();
  };
  useEffect(() => { input.current?.setCustomValidity((required ?? field.required) && !values.length ? m.chooseAtLeastOne : ''); }, [required, field.required, values.length, m]);
  useEffect(() => {
    const node = input.current;
    return node?.form ? onFormReset(node.form, () => { setOwn(defaultValues); setQuery(''); setOpen(false); }) : undefined;
  }, [defaultValues, form]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close); return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const named = choosingName(label, props['aria-label'], field.labelId ?? props['aria-labelledby'], id, m);
  return <div ref={root} className={cx('fx-choosing', className)} data-size={size} data-disabled={disabled || undefined} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }}>
    {label != null && <label className="fx-choosing-label" htmlFor={id}>{label}</label>}
    {name && values.map(value => <input key={value} type="hidden" name={name} form={form} value={value} disabled={disabled} />)}
    <div className="fx-input-wrap fx-tag-field" data-arrivals={arrivals || undefined} data-size={size} data-disabled={disabled || undefined} data-readonly={readOnly || undefined} data-invalid={(props['aria-invalid'] ?? field.invalid) || undefined}>
      {values.map(value => {
        const title = options.find(o => o.value === value)?.label ?? labels[value] ?? value;
        return <span key={value} className="fx-tag-token"><span title={title}>{title}</span>{!readOnly && <button type="button" className="fx-tag-remove" disabled={disabled} aria-label={m.removeValue(title)} onClick={() => { change(removeTag(values, value)); input.current?.focus(); }}><Icon name="x" size={12} /></button>}</span>;
      })}
      <input {...props} id={id} ref={node => { input.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} form={form} className="fx-input-control" value={query} disabled={disabled} readOnly={readOnly || limited} required={(required ?? field.required) && !values.length} role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={listed} aria-controls={listed ? listId : undefined} aria-activedescendant={listed && index >= 0 ? `${listId}-${index}` : undefined} aria-invalid={props['aria-invalid'] ?? field.invalid} aria-describedby={[props['aria-describedby'], field.hintId, field.errorId, limited ? `${id}-limit` : undefined].filter(Boolean).join(' ') || undefined}
        onFocus={onFocus} onBlur={onBlur} onClick={event => { onClick?.(event); if (!event.defaultPrevented && !disabled && !readOnly) setOpen(true); }} onChange={event => { onChange?.(event); setQuery(event.target.value); setActive(-1); setTyped(true); setOpen(true); }}
        onKeyDown={event => {
          onKeyDown?.(event); if (event.defaultPrevented || event.nativeEvent.isComposing || readOnly || disabled) return;
          if (event.key === 'Backspace' && query === '' && values.length) { event.preventDefault(); change(tagKey(values, query, event.key)); return; }
          if (limited) return;
          if (allowCustom && (event.key === ',' || (event.key === 'Enter' && (!open || index < 0))) && query.trim()) { event.preventDefault(); change(tagKey(values, query, event.key, true, max)); setQuery(''); return; }
          if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Home', 'End'].includes(event.key) || (!open && ['Home', 'End', 'Enter'].includes(event.key))) return;
          const next = comboboxKey({ open, active: index, query }, event.key, available);
          // An Enter with nothing highlighted, or an Escape with nothing to close or clear, is left for the form or dialog.
          if (event.key === 'Enter' && !next.handled) { setOpen(false); return; }
          if (!next.handled) return;
          event.preventDefault(); if (event.key === 'Escape') event.stopPropagation();
          setOpen(next.open); setActive(next.active); setTyped(false); if (next.clear) setQuery('');
          if (next.selected !== undefined) { pick(available.find(o => o.value === next.selected)!); setOpen(true); }
        }} />
    </div>
    {limited && <span id={`${id}-limit`} className="fx-choosing-hint" aria-hidden="true">{m.maxSelected(max)}</span>}
    {/* Mounted before it has anything to say, so the limit and the list's count are announced reliably. */}
    <span className="fx-sr-only" role="status" aria-live="polite" aria-atomic="true">{limited ? m.maxSelected(max) : listed ? choosingAnnouncement(shown.status, available.length, emptyText, m) : ''}</span>
    {listed && <ChoosingList id={listId} {...named.list} anchor={root} options={available} active={index} onPick={pick} onActive={setActive} status={shown.status} retry={shown.retry} emptyText={emptyText} renderOption={renderOption} />}
  </div>;
}
/** A token selector with free entry disabled by default, posting one field per selected value. */
export function MultiSelect(props: TagInputProps) { return <TagInput allowCustom={false} {...props} />; }
