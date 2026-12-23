"use client";

import { useEffect, useId, useImperativeHandle, useRef, useState, type ChangeEvent, type ComponentProps, type CSSProperties, type ReactNode, type Ref } from 'react';
import { onFormReset } from './form-reset';
import { cx } from './cx';
import { Icon } from './icons';
import { useField } from './Form';
import { useLocale } from './locale';
import { EMAIL_PATTERN, emailValidity } from './email-input';
import { DECIMAL_PATTERN, normaliseNumber, numberKey, numberValidity, parseNumber, stepNumber, type NumberOptions } from './number-input';
import { textareaCount } from './textarea-count';
import type { ControlSize } from './vocabulary';

/**
 * Field supplies the label, hint, error and shared state. Values stay strings so numeric drafts remain editable.
 * `className` styles the outer frame; the native control has its own class prop.
 */
type TextNode = HTMLInputElement | HTMLTextAreaElement;

/** Keep the DOM uncontrolled when requested, including native form resets. */
function useTextValue<T extends TextNode>({ value, defaultValue = '', onValueChange, onChange, ref }: {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onChange?: (event: ChangeEvent<T>) => void;
  ref?: Ref<T>;
}) {
  const node = useRef<T>(null);
  const [own, setOwn] = useState(defaultValue);
  const controlled = useRef(value);
  controlled.current = value;
  useImperativeHandle(ref, () => node.current!, []);
  useEffect(() => {
    const control = node.current;
    const form = control?.form;
    if (!form) return;
    return onFormReset(form, () => {
      if (!control) return;
      if (controlled.current !== undefined) control.value = controlled.current;
      setOwn(control.value);
    });
  }, [value]);

  const change = (event: ChangeEvent<T>) => {
    setOwn(event.currentTarget.value);
    onValueChange?.(event.currentTarget.value);
    onChange?.(event);
  };
  const setValue = (next: string) => {
    const control = node.current;
    if (!control || control.value === next) return;
    // The native setter bypasses React's value tracker, so one input event runs the same change handler as typing.
    const prototype = control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(control, next);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  };
  return { node, text: value ?? own, change, setValue };
}

function descriptions(...ids: Array<string | undefined>): string | undefined {
  return [...new Set(ids.flatMap(id => id?.split(/\s+/).filter(Boolean) ?? []))].join(' ') || undefined;
}

export interface InputProps extends Omit<ComponentProps<'input'>, 'size' | 'value' | 'defaultValue'> {
  /** Controlled text value; numeric inputs also use strings to preserve editable drafts. */
  value?: string;
  /** Initial uncontrolled text value, restored by native form reset. */
  defaultValue?: string;
  /** Reports the current text after typing or a built-in value action. */
  onValueChange?: (value: string) => void;
  /** Field size register; defaults to default. */
  size?: ControlSize;
  /** Content before the input, such as an icon or prefix. */
  leading?: ReactNode;
  /** Content after the input, before built-in action buttons. */
  trailing?: ReactNode;
  /** Shows a clear button for non-empty editable text; defaults to false, or true for SearchInput. */
  clearable?: boolean;
  /** Accessible clear-button name; defaults to Clear, or Clear search for SearchInput. */
  clearLabel?: string;
  /** className styles the wrapper; inputClassName styles the native control. */
  inputClassName?: string;
}

interface InputCoreProps extends InputProps {
  kind?: 'input' | 'search' | 'password' | 'number';
  loading?: boolean;
  numeric?: NumberOptions;
  unit?: ReactNode;
}

function InputCore({ kind = 'input', loading, numeric = {}, unit, size = 'default', leading, trailing, clearable = false, clearLabel,
  value, defaultValue, onValueChange, onChange, ref, className, inputClassName, id, disabled, required, readOnly,
  onFocus, onBlur, onKeyDown, type, 'aria-describedby': describedBy, 'aria-invalid': invalid, ...props }: InputCoreProps) {
  const field = useField();
  const m = useLocale().messages.forms;
  const { node, text, change, setValue } = useTextValue<HTMLInputElement>({ value, defaultValue, onValueChange, onChange, ref });
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const isDisabled = disabled ?? field.disabled;
  const isInvalid = invalid ?? field.invalid;
  const locked = isDisabled || readOnly;
  const search = kind === 'search';
  const number = kind === 'number';
  const email = kind === 'input' && type === 'email';
  const currentNumber = number ? parseNumber(text) : null;
  const currentOptions = useRef(numeric);
  currentOptions.current = numeric;
  // After every render, including a controlled parent declining a change. The input event below validates
  // synchronously before an immediate submit.
  useEffect(() => {
    if (number) node.current?.setCustomValidity(numberValidity(text, numeric, m));
    else if (email) node.current?.setCustomValidity(emailValidity(node.current.value, m));
  });
  const action = (next: string) => { setValue(next); node.current?.focus(); };
  const sizeProps = { 'data-size': size, 'data-disabled': isDisabled || undefined, 'data-readonly': readOnly || undefined,
    'data-invalid': isInvalid === true || isInvalid === 'true' || undefined, 'data-focused': focused || undefined };

  return <div className={cx('fx-input-wrap', className)} data-force-target {...sizeProps}>
    {(search || leading != null) && <span className="fx-input-leading">
      {search ? loading ? <span className="fx-input-spinner" aria-hidden="true" /> : <Icon name="search" /> : leading}
    </span>}
    <input {...props} ref={node} id={id ?? field.id} className={cx('fx-input-control', inputClassName)}
      type={kind === 'password' ? revealed ? 'text' : 'password' : number ? 'text' : search ? 'search' : type}
      inputMode={number ? 'decimal' : props.inputMode} role={number ? 'spinbutton' : props.role}
      pattern={props.pattern ?? (number ? DECIMAL_PATTERN : email ? EMAIL_PATTERN : undefined)}
      value={value} defaultValue={defaultValue} onChange={event => {
        if (number) event.currentTarget.setCustomValidity(numberValidity(event.currentTarget.value, numeric, m));
        change(event);
        if (number) queueMicrotask(() => {
          // A controlled parent can reject the same draft twice without another render, so validate the value React actually
          // restored.
          const control = node.current;
          if (control) control.setCustomValidity(numberValidity(control.value, currentOptions.current, m));
        });
      }} disabled={isDisabled} readOnly={readOnly}
      onInput={event => {
        if (number) event.currentTarget.setCustomValidity(numberValidity(event.currentTarget.value, numeric, m));
        else if (email) event.currentTarget.setCustomValidity(emailValidity(event.currentTarget.value, m));
        props.onInput?.(event);
      }}
      required={required ?? field.required} aria-invalid={isInvalid || undefined}
      aria-describedby={descriptions(describedBy, field.hintId, field.errorId)}
      aria-busy={loading || props['aria-busy']} data-fx-search={search || undefined}
      aria-valuenow={number ? currentNumber ?? undefined : props['aria-valuenow']}
      aria-valuemin={number ? numeric.min : props['aria-valuemin']} aria-valuemax={number ? numeric.max : props['aria-valuemax']}
      onFocus={event => { setFocused(true); onFocus?.(event); }}
      onBlur={event => {
        setFocused(false);
        if (number && !locked) setValue(normaliseNumber(event.currentTarget.value, numeric));
        onBlur?.(event);
      }}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (!number || locked || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const next = numberKey(event.key, event.currentTarget.value, numeric, event.shiftKey);
        if (next !== null) { event.preventDefault(); setValue(next); }
      }}
    />
    {unit != null && <span className="fx-input-unit">{unit}</span>}
    {trailing != null && <span className="fx-input-trailing">{trailing}</span>}
    {search && !text && !focused && !isDisabled && <kbd className="fx-input-keycap fx-kbd" aria-hidden="true">/</kbd>}
    {clearable && text && !readOnly && <button type="button" className="fx-input-action" aria-label={clearLabel ?? (search ? m.clearSearch : m.clear)} disabled={isDisabled} onClick={() => action('')}><Icon name="x" /></button>}
    {kind === 'password' && <button type="button" className="fx-input-action" aria-label={m.showPassword} aria-pressed={revealed} disabled={isDisabled} onClick={() => { setRevealed(!revealed); node.current?.focus(); }}><Icon name={revealed ? 'eye-off' : 'eye'} /></button>}
    {number && <span className="fx-number-steppers">
      <button type="button" className="fx-number-step" aria-label={m.decreaseValue} disabled={locked || (numeric.min !== undefined && currentNumber !== null && currentNumber <= numeric.min)} onClick={event => action(stepNumber(node.current?.value ?? text, event.shiftKey ? -10 : -1, numeric))}><Icon name="minus" /></button>
      <button type="button" className="fx-number-step" aria-label={m.increaseValue} disabled={locked || (numeric.max !== undefined && currentNumber !== null && currentNumber >= numeric.max)} onClick={event => action(stepNumber(node.current?.value ?? text, event.shiftKey ? 10 : 1, numeric))}><Icon name="plus" /></button>
    </span>}
  </div>;
}

/** A text input with field context, optional adornments and a clear action. */
export function Input(props: InputProps) { return <InputCore {...props} />; }
export interface SearchInputProps extends Omit<InputProps, 'type' | 'leading'> {
  /** Replaces the search icon with a spinner and marks the input busy. */
  loading?: boolean;
}
/** A search field with a clear button and the suite's slash-to-search marker. */
export function SearchInput({ clearable = true, ...props }: SearchInputProps) {
  return <InputCore {...props} kind="search" clearable={clearable} />;
}
export type PasswordInputProps = Omit<InputProps, 'type'>;
/** A password field with an accessible reveal toggle that preserves input focus. */
export function PasswordInput(props: PasswordInputProps) { return <InputCore {...props} kind="password" />; }
export interface NumberInputProps extends Omit<InputProps, 'type' | 'min' | 'max' | 'step'>, NumberOptions {
  /** Unit text or content displayed beside the editable numeric value. */
  unit?: ReactNode;
}
/**
 * Native decimal pattern works before hydration. Bounds and stepping require script.
 * @property min - Inclusive lower numeric bound for validation and stepping; omitted means no lower bound.
 * @property max - Inclusive upper numeric bound for validation and stepping; omitted means no upper bound.
 * @property step - Amount added or subtracted by the step buttons and arrow keys; defaults to 1.
 */
export function NumberInput({ min, max, step, ...props }: NumberInputProps) {
  return <InputCore {...props} kind="number" numeric={{ min, max, step }} />;
}

export interface TextareaProps extends Omit<ComponentProps<'textarea'>, 'value' | 'defaultValue'> {
  /** Controlled text value. */
  value?: string;
  /** Initial uncontrolled text value, restored by native form reset. */
  defaultValue?: string;
  /** Reports the current text after an input change. */
  onValueChange?: (value: string) => void;
  /** Field size register; defaults to default. */
  size?: ControlSize;
  /** Grows the textarea to fit its content within the row bounds; defaults to false. */
  autoGrow?: boolean;
  /** Maximum visible rows while auto-growing; never lower than rows, and unlimited when omitted. */
  maxRows?: number;
  /** Displays a live character count and any limit; defaults to false. */
  showCount?: boolean;
  /** Let typing pass maxLength, using it as a warning threshold instead. */
  softLimit?: boolean;
  /** Counts the text the way its destination does (a social network's graphemes); defaults to UTF-16 length. With it, maxLength is a warning threshold, as softLimit makes it, since the native limit counts otherwise. */
  measure?: (text: string) => number;
  /** Additional classes on the native textarea; className styles the wrapper. */
  textareaClassName?: string;
  /** Sets the text in the suite's mono face, for source a person pastes or writes (HTML, Markdown); defaults to false. */
  mono?: boolean;
}

/** A field-aware textarea with optional content growth, character count and a soft length limit. */
export function Textarea({ value, defaultValue, onValueChange, onChange, ref, className, textareaClassName, mono = false, size = 'default', autoGrow = false,
  rows = 3, maxRows, showCount = false, softLimit, measure, maxLength, disabled, required, readOnly, id,
  'aria-describedby': describedBy, 'aria-invalid': invalid, style, ...props }: TextareaProps) {
  const field = useField();
  const m = useLocale().messages.forms;
  const countId = useId();
  const { node, text, change } = useTextValue<HTMLTextAreaElement>({ value, defaultValue, onValueChange, onChange, ref });
  const isDisabled = disabled ?? field.disabled;
  const isInvalid = invalid ?? field.invalid;
  const count = textareaCount(text, maxLength, softLimit || !!measure, m, measure);
  const minimumRows = Math.max(1, rows);
  const maximumRows = maxRows === undefined ? undefined : Math.max(minimumRows, maxRows);

  useEffect(() => {
    const control = node.current;
    if (!autoGrow || !control || CSS.supports('field-sizing', 'content')) return;
    const resize = () => {
      const css = getComputedStyle(control);
      const lineHeight = parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.5;
      const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
      const border = parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth);
      const lower = minimumRows * lineHeight + padding + border;
      const upper = maximumRows === undefined ? Infinity : maximumRows * lineHeight + padding + border;
      control.style.height = 'auto';
      const height = Math.max(lower, Math.min(upper, control.scrollHeight + border));
      control.style.height = `${height}px`;
      control.style.overflowY = control.scrollHeight + border > upper ? 'auto' : 'hidden';
    };
    resize();
    let width = control.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = control.getBoundingClientRect().width;
      if (next !== width) { width = next; resize(); }
    });
    observer.observe(control);
    return () => { observer.disconnect(); control.style.height = ''; control.style.overflowY = ''; };
  }, [autoGrow, text, minimumRows, maximumRows, node]);

  return <div className={cx('fx-textarea-wrap', className)} data-size={size} data-disabled={isDisabled || undefined} data-readonly={readOnly || undefined} data-invalid={isInvalid === true || isInvalid === 'true' || undefined}>
    <textarea {...props} ref={node} id={id ?? field.id} className={cx('fx-textarea-control', textareaClassName)} data-autogrow={autoGrow || undefined} data-mono={mono || undefined}
      value={value} defaultValue={defaultValue} onChange={change} rows={minimumRows} maxLength={softLimit || measure ? undefined : maxLength}
      disabled={isDisabled} readOnly={readOnly} required={required ?? field.required} aria-invalid={isInvalid || undefined}
      aria-describedby={descriptions(describedBy, field.hintId, field.errorId, showCount ? countId : undefined)}
      style={{ '--fx-textarea-rows': minimumRows, '--fx-textarea-max-rows': maximumRows, ...style } as CSSProperties} />
    {showCount && <span id={countId} className="fx-textarea-count" data-tone={count.tone} aria-live="polite" aria-atomic="true">{count.text}{count.limit !== undefined && <span className="fx-visually-hidden">{m.charactersAfterLimit}</span>}</span>}
  </div>;
}
