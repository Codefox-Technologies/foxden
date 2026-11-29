"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { Button, IconButton, buttonClass } from './controls';
import { Input } from './inputs';
import type { ControlSize } from './vocabulary';
import { onFormReset } from './form-reset';
import { useLocale } from './locale';
import { addListEntry, removeListEntry, validateList, type ListValidator } from './file-state';

/** One entry per row, promoted from Culpeo's OriginList. Live validation is
 * also native custom validity, so Enter and a form button honour the same
 * refusal. name posts one hidden value per row after hydration; native fields
 * post before it. Empty rows are kept verbatim.
 */
export interface ListEditorProps extends Omit<ComponentProps<'div'>, 'defaultValue' | 'onChange'> {
  /** Visible group name and prefix for each entry's accessible label. */
  label: string;
  /** Controlled list of strings, preserving empty entries. */
  value?: readonly string[];
  /** Initial uncontrolled entries and form-reset value; defaults to an empty list. */
  defaultValue?: readonly string[];
  /** Called with the complete next list after an edit, insertion or removal. */
  onValueChange?: (value: string[]) => void;
  /** Receives the value, index and full list; return an error string or null/undefined for valid input. */
  validate?: ListValidator;
  /** Placeholder shared by the entry fields. */
  placeholder?: string;
  /** Form field name posted once per entry. */
  name?: string;
  /** Add-button text; defaults to Add entry. */
  addLabel?: string;
  /** Disables editing, insertion, removal and form submission of entries. */
  disabled?: boolean;
  /** Keeps entries readable while blocking edits and hiding add and remove controls. */
  readOnly?: boolean;
  /** Maximum entry count for insertion; defaults to no limit. */
  max?: number;
  /** Entry-field and action-button size register; defaults to default. */
  size?: ControlSize;
}
const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const NONE: readonly string[] = [];
/** Edits a string list one row at a time with live validation and native form submission. */
export function ListEditor({ label, value, defaultValue, onValueChange, validate, placeholder, name, addLabel, disabled, readOnly, max = Infinity, size = 'default', className, ref, ...props }: ListEditorProps) {
  const values = value, defaultValues = defaultValue ?? NONE;
  const m = useLocale().messages.lists;
  const id = useId(), root = useRef<HTMLDivElement>(null), addButton = useRef<HTMLButtonElement>(null), focusIndex = useRef<number | null>(null);
  const [own, setOwn] = useState<readonly string[]>(defaultValues), [notice, setNotice] = useState(''), [enhanced, setEnhanced] = useState(false);
  const entries = values ?? own, problems = validateList(entries, validate);
  const blocked = disabled || readOnly;
  useEffect(() => { setEnhanced(true); }, []);
  useEffect(() => {
    const form = root.current?.closest('form');
    if (form) return onFormReset(form, () => { if (values === undefined) setOwn(defaultValues); setNotice(''); });
  }, [values, defaultValues]);
  useBeforePaint(() => {
    const inputs = root.current?.querySelectorAll<HTMLInputElement>('input:not([type="hidden"])');
    inputs?.forEach((input, index) => input.setCustomValidity(problems[index] ?? ''));
    if (focusIndex.current !== null) {
      (inputs?.[focusIndex.current] ?? addButton.current)?.focus();
      focusIndex.current = null;
    }
  });
  const change = (next: string[]) => { if (blocked) return; if (values === undefined) setOwn(next); onValueChange?.(next); };
  const add = (index = entries.length) => {
    if (blocked || entries.length >= max) return;
    focusIndex.current = index;
    change(addListEntry(entries, index));
    setNotice(m.entryAdded(index + 1));
  };
  return <div {...props} ref={element => { root.current = element; if (typeof ref === 'function') return ref(element); if (ref) ref.current = element; }} className={cx('fx-list-editor', className)} role="group" aria-labelledby={`${id}-label`}>
    <span id={`${id}-label`} className="fx-file-label">{label}</span>
    {!entries.length && <p className="fx-file-meta">{m.noEntries}</p>}
    <ul className="fx-list-editor-rows">{entries.map((value, index) => <li key={index}>
      <div className="fx-list-editor-row"><Input name={enhanced ? undefined : name} value={value} size={size} placeholder={placeholder} disabled={disabled} readOnly={readOnly}
        aria-label={m.entryLabel(label, index + 1)} aria-invalid={!!problems[index] || undefined} aria-describedby={problems[index] ? `${id}-${index}-error` : undefined}
        onValueChange={text => change(entries.map((entry, at) => at === index ? text : entry))}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && !blocked) { event.preventDefault(); add(index + 1); } }} />
        {!readOnly && <IconButton type="button" className={buttonClass({ size })} disabled={disabled} aria-label={m.removeEntry(index + 1, value)} onClick={() => {
          focusIndex.current = Math.min(index, entries.length - 2); change(removeListEntry(entries, index)); setNotice(m.entryRemoved(index + 1));
        }}><Icon name="x" /></IconButton>}
      </div>
      {problems[index] && <p id={`${id}-${index}-error`} className="fx-form-error"><Icon name="alert" size={14} />{problems[index]}</p>}
      {name && <input type="hidden" name={name} value={value} disabled={disabled || !enhanced} />}
    </li>)}</ul>
    {!readOnly && <Button ref={addButton} type="button" size={size} disabled={disabled || entries.length >= max} onClick={() => add()}><Icon name="plus" />{addLabel ?? m.addEntry}</Button>}
    <span className="fx-sr-only" role="status">{notice}</span>
  </div>;
}
