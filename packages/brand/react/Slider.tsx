"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties } from 'react';
import { cx } from './cx';
import { onFormReset } from './form-reset';
import { percentage, sliderKey, snapValue } from './slider-state';
import type { ControlSize } from './vocabulary';

export type SliderMark = number | {
  /** Numeric position of the mark within the slider's bounds. */
  value: number;
  /** Text displayed for this mark instead of the formatted numeric value. */
  label: string;
};
type BaseProps = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'size' | 'min' | 'max' | 'step' | 'type'> & {
  /** Visible field label and accessible name of the slider. */
  label: string;
  /** Minimum value in the caller's units; defaults to 0. */
  min?: number;
  /** Maximum value in the caller's units; defaults to 100. */
  max?: number;
  /** Positive increment in the caller's units; defaults to 1, also used for non-positive steps. */
  step?: number;
  /** Positions or labelled positions shown along the track; defaults to none. */
  marks?: readonly SliderMark[];
  /** Formats numeric values for the readout, accessibility and unlabelled marks. */
  format?: (value: number) => string;
  /** Shows the formatted value beside the label; defaults to true. */
  showValue?: boolean;
  /** Control size register; defaults to default. */
  size?: ControlSize;
};
export interface SliderProps extends BaseProps {
  /** Controlled numeric value, snapped to the step and bounded by min and max. */
  value?: number;
  /** Initial uncontrolled value; defaults to min and is restored on form reset. */
  defaultValue?: number;
  /** Reports the next snapped numeric value after an interaction. */
  onValueChange?: (value: number) => void;
}
const plain = (value: number) => String(value);
/** Native range inputs retain platform arrow keys, touch and form semantics.
 */
export function Slider({ label, value: controlled, defaultValue, onValueChange, min = 0, max = 100, step = 1, marks = [], format = plain, showValue = true, size = 'default', name, form, className, ref, id: suppliedId, disabled, readOnly, onChange, onKeyDown, ...props }: SliderProps) {
  const auto = useId(); const id = suppliedId ?? auto; const input = useRef<HTMLInputElement>(null);
  const bounds = { min, max: Math.max(min, max), step: step > 0 ? step : 1 };
  const [own, setOwn] = useState(defaultValue ?? min);
  const value = snapValue(controlled ?? own, bounds);
  useEffect(() => {
    const parent = input.current?.form;
    return parent ? onFormReset(parent, () => setOwn(defaultValue ?? min)) : undefined;
  }, [defaultValue, min, max, form]);
  const change = (next: number) => {
    if (readOnly || disabled) return;
    const result = snapValue(next, bounds);
    if (controlled === undefined) setOwn(result);
    onValueChange?.(result);
  };
  return <div className={cx('fx-slider', className)} data-size={size} data-disabled={disabled || undefined} data-readonly={readOnly || undefined}>
    <div className="fx-slider-heading"><label id={`${id}-label`} className="fx-choosing-label" htmlFor={id}>{label}</label>{showValue && <output className="fx-slider-value" htmlFor={id}>{format(value)}</output>}</div>
    <div className="fx-slider-track" style={{ '--fx-slider-end': `${percentage(value, min, max)}%` } as CSSProperties}>
      <input {...props} id={id} ref={node => { input.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} className="fx-slider-input" type="range" name={name} form={form} value={value} min={min} max={bounds.max} aria-valuemin={min} aria-valuemax={bounds.max} step={bounds.step} disabled={disabled} aria-readonly={readOnly || undefined} aria-label={label} aria-valuetext={format(value)} onPointerDown={event => { props.onPointerDown?.(event); if (readOnly) event.preventDefault(); }} onChange={event => { if (!readOnly) { onChange?.(event); change(Number(event.target.value)); } }} onKeyDown={event => {
        onKeyDown?.(event); if (event.defaultPrevented) return;
        if (readOnly && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) { event.preventDefault(); return; }
        const next = sliderKey(value, event.key, bounds); if (next !== null) { event.preventDefault(); change(next); }
      }} />
    </div>
    {!!marks.length && <div className="fx-slider-marks" aria-hidden="true">{marks.map(mark => { const v = typeof mark === 'number' ? mark : mark.value; return <span key={v} style={{ insetInlineStart: `${percentage(v, min, max)}%` }} data-edge={v <= min ? 'start' : v >= max ? 'end' : undefined}>{typeof mark === 'number' ? format(mark) : mark.label}</span>; })}</div>}
  </div>;
}
