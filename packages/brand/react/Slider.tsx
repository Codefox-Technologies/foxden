"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties } from 'react';
import { cx } from './cx';
import { onFormReset } from './form-reset';
import { useLocale } from './locale';
import { percentage, rangeValue, sliderKey, snapValue } from './slider-state';
import type { ControlSize } from './vocabulary';

export type SliderMark = number | {
  /** Numeric position of the mark within the slider's bounds. */
  value: number;
  /** Text displayed for this mark instead of the formatted numeric value. */
  label: string;
};
type BaseProps = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'size' | 'min' | 'max' | 'step' | 'type'> & {
  /** Visible field label and accessible name of the slider handles. */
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
export interface RangeSliderProps extends BaseProps {
  /** Controlled lower and upper values in the caller's units. */
  value?: readonly [number, number];
  /** Initial uncontrolled bounds; defaults to [min, max] and is restored on form reset. */
  defaultValue?: readonly [number, number];
  /** Reports the next lower and upper values; handles cannot cross. */
  onValueChange?: (value: [number, number]) => void;
  /** Accessible suffix for the lower handle; defaults to Minimum. */
  lowerLabel?: string;
  /** Accessible suffix for the upper handle; defaults to Maximum. */
  upperLabel?: string;
}
const plain = (value: number) => String(value);
/** Native range inputs retain platform arrow keys, touch and form semantics.
 * RangeSlider posts two controls under name, lower then upper. Handles cannot cross.
 */
export function Slider(props: SliderProps) { return <SliderControl {...props} />; }
/** Chooses a bounded interval with two native handles, posting lower then upper under one name. */
export function RangeSlider(props: RangeSliderProps) { return <SliderControl {...props} range />; }
function SliderControl({ range, label, value: controlled, defaultValue, onValueChange, min = 0, max = 100, step = 1, marks = [], format = plain, showValue = true, size = 'default', lowerLabel, upperLabel, name, form, className, ref, id: suppliedId, disabled, readOnly, onChange, onKeyDown, ...props }: BaseProps & {
  range?: boolean; value?: number | readonly [number, number]; defaultValue?: number | readonly [number, number];
  onValueChange?: ((value: number) => void) | ((value: [number, number]) => void); lowerLabel?: string; upperLabel?: string;
}) {
  const auto = useId(); const id = suppliedId ?? auto; const input = useRef<HTMLInputElement>(null); const m = useLocale().messages.forms;
  const bounds = { min, max: Math.max(min, max), step: step > 0 ? step : 1 };
  const initial = defaultValue ?? (range ? [min, max] : min);
  const [own, setOwn] = useState<number | readonly number[]>(initial); const value = controlled ?? own;
  const values = (typeof value === 'number' ? [value] : [...value]).map(v => snapValue(v, bounds));
  if (range) { if (values.length < 2) values.push(bounds.max); values.sort((a, b) => a - b); }
  useEffect(() => {
    const parent = input.current?.form;
    return parent ? onFormReset(parent, () => setOwn(defaultValue ?? (range ? [min, max] : min))) : undefined;
  }, [defaultValue, range, min, max, form]);
  const change = (handle: number, next: number) => {
    if (readOnly || disabled) return;
    const result = range ? rangeValue(values as [number, number], handle as 0 | 1, next, bounds) : snapValue(next, bounds);
    if (controlled === undefined) setOwn(result);
    if (range) (onValueChange as RangeSliderProps['onValueChange'])?.(result as [number, number]);
    else (onValueChange as SliderProps['onValueChange'])?.(result as number);
  };
  return <div className={cx('fx-slider', className)} data-size={size} data-disabled={disabled || undefined} data-readonly={readOnly || undefined}>
    <div className="fx-slider-heading"><label id={`${id}-label`} className="fx-choosing-label" htmlFor={id}>{label}</label>{showValue && <output className="fx-slider-value" htmlFor={range ? `${id} ${id}-upper` : id}>{values.length > 1 ? m.sliderRange(format(values[0]!), format(values[1]!)) : format(values[0]!)}</output>}</div>
    <div className="fx-slider-track" data-range={range || undefined} style={{ '--fx-slider-start': `${range ? percentage(values[0]!, min, max) : 0}%`, '--fx-slider-end': `${percentage(values.at(-1)!, min, max)}%` } as CSSProperties}>
      {values.map((v, handle) => <input {...props} key={handle} id={handle ? `${id}-upper` : id} ref={node => { if (handle) return; input.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} className="fx-slider-input" type="range" name={name} form={form} value={v} min={min} max={bounds.max} aria-valuemin={range && handle ? values[0] : min} aria-valuemax={range && !handle ? values[1] : bounds.max} step={bounds.step} disabled={disabled} aria-readonly={readOnly || undefined} aria-label={range ? m.sliderHandle(label, handle ? upperLabel ?? m.sliderMaximum : lowerLabel ?? m.sliderMinimum) : label} aria-valuetext={format(v)} onPointerDown={event => { props.onPointerDown?.(event); if (readOnly) event.preventDefault(); }} onChange={event => { if (!readOnly) { onChange?.(event); change(handle, Number(event.target.value)); } }} onKeyDown={event => {
        onKeyDown?.(event); if (event.defaultPrevented) return;
        if (readOnly && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) { event.preventDefault(); return; }
        const next = sliderKey(v, event.key, bounds); if (next !== null) { event.preventDefault(); change(handle, next); }
      }} />)}
    </div>
    {!!marks.length && <div className="fx-slider-marks" aria-hidden="true">{marks.map(mark => { const v = typeof mark === 'number' ? mark : mark.value; return <span key={v} style={{ insetInlineStart: `${percentage(v, min, max)}%` }} data-edge={v <= min ? 'start' : v >= max ? 'end' : undefined}>{typeof mark === 'number' ? format(mark) : mark.label}</span>; })}</div>}
  </div>;
}
