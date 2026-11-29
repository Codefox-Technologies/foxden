"use client";

import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { Textarea, type TextareaProps } from './inputs';
import { Person } from './Avatar';
import { ChoosingList } from './Combobox';
import { mentionAt, insertMention } from './mentions-state';
import { choosingAnnouncement } from './combobox-state';
import { rankFuzzy } from './fuzzy';
import { rove } from './overlay';
import { cx } from './cx';
import { onFormReset } from './form-reset';
import { useField } from './Form';
import { useLocale } from './locale';

export type MentionPerson = {
  /** Stable identity used for suggestion keys and selection. */
  id: string;
  /** Display name inserted into the plain-text mention. */
  name: string;
  /** Secondary suggestion text and searchable detail, preferred over email for display. */
  detail?: string;
  /** Searchable address and fallback secondary suggestion text. */
  email?: string;
  /** Stored person hue passed to the suggestion avatar. */
  hue?: ComponentProps<typeof Person>['hue']
};
export interface MentionsTextareaProps extends TextareaProps {
  /** Optional visible label above the textarea. */
  label?: string;
  /** People eligible for mention suggestions; up to eight fuzzy matches are shown. */
  people: readonly MentionPerson[]
}

/** Culpeo's caret query and plain-text insertion, with Vulpes' focused-field
 * listbox. A mention names a person; notifying them is the product's decision.
 */
export function MentionsTextarea({ people, label, value: controlled, defaultValue = '', onValueChange, className, ref, id: suppliedId, onChange, onSelect, onKeyDown, onBlur, onScroll, onFocus, disabled, readOnly, ...props }: MentionsTextareaProps) {
  const m = useLocale().messages.conversation;
  const context = useField(); const auto = useId(); const id = suppliedId ?? context.id ?? auto; const listId = `${id}-mentions`;
  const field = useRef<HTMLTextAreaElement>(null);
  const [own, setOwn] = useState(defaultValue); const value = controlled ?? own;
  const [caret, setCaret] = useState(0); const [active, setActive] = useState(0); const [dismissed, setDismissed] = useState(false);
  const [point, setPoint] = useState<{ left: number; top: number }>();
  const at = mentionAt(value, caret);
  const matches = at ? rankFuzzy(at.query, people, p => [p.name, p.email ?? '', p.detail ?? '']).slice(0, 8) : [];
  const index = Math.min(active, Math.max(0, matches.length - 1));
  const open = !!at && !dismissed && !disabled && !readOnly;
  useEffect(() => {
    const parent = field.current?.form;
    return parent ? onFormReset(parent, () => { setOwn(defaultValue); setDismissed(true); setCaret(0); }) : undefined;
  }, [defaultValue, props.form]);
  function track() {
    const node = field.current; if (!node) return;
    setCaret(node.selectionStart);
    // A mirror measures wrapped text with the native textarea's exact metrics.
    const mirror = document.createElement('div'); const mark = document.createElement('span');
    const computed = getComputedStyle(node);
    for (const property of ['box-sizing', 'width', 'padding', 'border-width', 'border-style', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'word-spacing', 'tab-size', 'text-indent']) mirror.style.setProperty(property, computed.getPropertyValue(property));
    Object.assign(mirror.style, { position: 'fixed', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', left: '0', top: '0' });
    mirror.textContent = node.value.slice(0, node.selectionStart); mark.textContent = node.value.slice(node.selectionStart) || '.';
    mirror.append(mark); document.body.append(mirror);
    setPoint({ left: Math.min(node.clientWidth - 8, Math.max(8, mark.offsetLeft - node.scrollLeft)), top: Math.min(node.clientHeight, Math.max(0, mark.offsetTop - node.scrollTop)) + (parseFloat(computed.lineHeight) || 20) });
    mirror.remove();
  }
  function pick(person: MentionPerson) {
    const result = insertMention(value, caret, person.name); if (!result) return;
    if (controlled === undefined) setOwn(result.text); onValueChange?.(result.text); setDismissed(true); setCaret(result.caret);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(result.caret, result.caret); });
  }
  return <div className={cx('fx-choosing', 'fx-mentions', className)}>
    {label && <label className="fx-choosing-label" htmlFor={id}>{label}</label>}
    <Textarea {...props} id={id} disabled={disabled} readOnly={readOnly} ref={node => { field.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} value={value} onValueChange={next => { if (controlled === undefined) setOwn(next); onValueChange?.(next); }} aria-autocomplete="list" aria-haspopup="listbox" aria-controls={open ? listId : undefined} aria-activedescendant={open && matches.length ? `${listId}-${index}` : undefined}
      onChange={event => { onChange?.(event); setDismissed(false); setActive(0); track(); }} onSelect={event => { onSelect?.(event); track(); }} onScroll={event => { onScroll?.(event); track(); }} onBlur={event => { onBlur?.(event); setDismissed(true); }} onFocus={event => { onFocus?.(event); setDismissed(false); track(); }}
      onKeyDown={event => {
        onKeyDown?.(event); if (event.defaultPrevented || event.nativeEvent.isComposing || !open) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDismissed(true); return; }
        const next = rove(event.key, matches.length, index);
        if (next !== null) { event.preventDefault(); setActive(next); }
        else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.shiftKey && matches[index]) { event.preventDefault(); event.stopPropagation(); pick(matches[index]!); }
      }} />
    {open && <ChoosingList id={listId} label={m.mentionList} anchor={field} point={point} options={matches.map(p => ({ value: p.id, label: p.name, detail: p.detail ?? p.email }))} active={index} onActive={setActive} onPick={option => pick(matches.find(p => p.id === option.value)!)} emptyText={m.noMentionMatch} renderOption={option => { const person = matches.find(p => p.id === option.value)!; return <Person name={person.name} detail={person.detail ?? person.email} hue={person.hue} size="xs" />; }} />}
    {/* Mounted before it has anything to say, so the count of people is announced reliably. */}
    <span className="fx-sr-only" role="status" aria-live="polite" aria-atomic="true">{open ? choosingAnnouncement('ready', matches.length, m.noMentionMatch) : ''}</span>
  </div>;
}
