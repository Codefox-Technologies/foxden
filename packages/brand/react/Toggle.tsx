"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { Kbd } from './Kbd';
import { readingDirection } from './locale';
import { logicalKey } from './locale-defaults';
import { rove } from './overlay';
import { toggleValue } from './combobox-state';
import { onFormReset } from './form-reset';
import type { ControlSize } from './vocabulary';

/** A pressed command, distinct from Segmented's mutually exclusive view. */
export interface ToggleButtonProps extends ComponentProps<'button'> {
  /** Controlled pressed state. */
  pressed?: boolean;
  /** Initial uncontrolled pressed state, restored on form reset; defaults to false. */
  defaultPressed?: boolean;
  /** Reports the next pressed state after activation. */
  onPressedChange?: (pressed: boolean) => void;
  /** Optional icon before the button label. */
  icon?: ReactNode;
  /** Visible button label; falls back to children when omitted. */
  label?: ReactNode;
  /** Shortcut key names shown as a key-cap hint; does not bind the shortcut. */
  keys?: readonly string[];
  /** Control size register; defaults to default. */
  size?: ControlSize;
  /** Keeps the button focusable while preventing pressed-state changes. */
  readOnly?: boolean;
}
/** A pressed-state command that posts its value only while pressed. */
export function ToggleButton({ pressed: controlled, defaultPressed = false, onPressedChange, icon, label, keys, size = 'default', readOnly, className, onClick, children, name, value = "on", form, ref, ...props }: ToggleButtonProps) {
  const [own, setOwn] = useState(defaultPressed); const pressed = controlled ?? own;
  // Set only when the person turns it on, so the icon pops for their press and never on mount or a reset.
  const [pop, setPop] = useState(false);
  if (pop && !pressed) setPop(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const parent = button.current?.form;
    return parent ? onFormReset(parent, () => setOwn(defaultPressed)) : undefined;
  }, [defaultPressed, form]);
  return <>{name && pressed && <input type="hidden" name={name} form={form} value={value} disabled={props.disabled} />}<button type="button" {...props} form={form} ref={node => { button.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} className={cx('fx-toggle', className)} data-size={size} data-readonly={readOnly || undefined} data-pop={pop || undefined} aria-pressed={pressed} onClick={event => {
    onClick?.(event); if (event.defaultPrevented || readOnly) return;
    setPop(!pressed); if (controlled === undefined) setOwn(!pressed); onPressedChange?.(!pressed);
  }}>{icon}{(label ?? children) != null && <span className="fx-toggle-label" title={typeof (label ?? children) === "string" ? String(label ?? children) : undefined}>{label ?? children}</span>}{keys && <Kbd keys={keys} />}</button></>;
}
export type ToggleItem = {
  /** Unique value posted and selected for this toggle. */
  value: string;
  /** Visible toggle name and overflow tooltip text. */
  label: string;
  /** Optional icon before the toggle name. */
  icon?: ReactNode;
  /** Shortcut key names displayed as a hint without binding the shortcut. */
  keys?: readonly string[];
  /** Disables this toggle and excludes it from keyboard movement. */
  disabled?: boolean;
};
type Common = Omit<ComponentProps<'div'>, 'defaultValue' | 'onChange'> & {
  /** Accessible name of the toggle group. */
  label: string;
  /** Toggle definitions in display order. */
  items: readonly ToggleItem[];
  /** Size register applied to every toggle; defaults to default. */
  size?: ControlSize;
  /** Disables every toggle and prevents selected values from posting. */
  disabled?: boolean;
  /** Allows focus while preventing changes to the selected values. */
  readOnly?: boolean;
  /** Form field name used for each selected value. */
  name?: string;
  /** DOM ID of the associated form, including for hidden posted values. */
  form?: string;
};
export type ToggleGroupProps = Common & (
  {
  /** Selects single-value or multiple-value mode; single mode also permits no selection. */
  type: 'single';
  /** Controlled selection: a string in single mode or an array in multiple mode. */
  value?: string;
  /** Initial uncontrolled selection, restored on form reset; defaults to empty. */
  defaultValue?: string;
  /** Reports the next selection using the string or array shape of the selected mode. */
  onValueChange?: (value: string) => void;
} |
  {
  /** Selects single-value or multiple-value mode; single mode also permits no selection. */
  type: 'multiple';
  /** Controlled selection: a string in single mode or an array in multiple mode. */
  value?: readonly string[];
  /** Initial uncontrolled selection, restored on form reset; defaults to empty. */
  defaultValue?: readonly string[];
  /** Reports the next selection using the string or array shape of the selected mode. */
  onValueChange?: (value: string[]) => void;
}
);
/** Groups single or multiple pressed commands with arrow-key navigation and form values. */
export function ToggleGroup({ label, items, size = 'default', disabled, readOnly, name, form, className, onKeyDown, ...props }: ToggleGroupProps) {
  const { type, value: controlled, defaultValue, onValueChange, ...native } = props;
  const [own, setOwn] = useState<string | readonly string[]>(defaultValue ?? (type === 'single' ? '' : []));
  const value = controlled ?? own; const values = typeof value === 'string' ? value ? [value] : [] : value;
  const [focused, setFocused] = useState<string>(); const root = useRef<HTMLDivElement>(null);
  const tab = items.find(o => !o.disabled && o.value === focused)?.value ?? items.find(o => !o.disabled && values.includes(o.value))?.value ?? items.find(o => !o.disabled)?.value;
  const hidden = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const parent = hidden.current?.form;
    return parent ? onFormReset(parent, () => setOwn(defaultValue ?? (type === 'single' ? '' : []))) : undefined;
  }, [defaultValue, type, form]);
  return <div {...native} ref={node => { root.current = node; if (typeof native.ref === 'function') return native.ref(node); if (native.ref) native.ref.current = node; }} role="group" aria-label={label} aria-disabled={disabled || undefined} className={cx('fx-toggle-group', className)} onKeyDown={event => {
    onKeyDown?.(event); if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    // Under rtl the row runs from the right, so ArrowLeft is the next button.
    const logical = logicalKey(event.key, readingDirection(event.currentTarget));
    const key = logical === 'ArrowRight' ? 'ArrowDown' : logical === 'ArrowLeft' ? 'ArrowUp' : logical;
    const next = rove(key, buttons.length, buttons.indexOf(document.activeElement as HTMLButtonElement));
    if (next !== null) { event.preventDefault(); buttons[next]?.focus(); }
  }}>
    <input ref={hidden} type="hidden" form={form} disabled />
    {name && values.map(v => <input key={v} type="hidden" name={name} form={form} value={v} disabled={disabled} />)}
    {items.map(item => <ToggleButton key={item.value} size={size} icon={item.icon} label={item.label} keys={item.keys} disabled={disabled || item.disabled} readOnly={readOnly} pressed={values.includes(item.value)} tabIndex={item.value === tab ? 0 : -1} onFocus={() => setFocused(item.value)} onPressedChange={() => {
      const next = toggleValue(value, item.value, type); if (controlled === undefined) setOwn(next);
      if (props.type === 'single') props.onValueChange?.(next as string); else props.onValueChange?.(next as string[]);
    }} />)}
  </div>;
}
