"use client";

import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { normaliseHex, swatchInk } from './combobox-state';
import { onFormReset } from './form-reset';
import { cx } from './cx';
import { Icon } from './icons';
import { useField } from './Form';
import { useLocale } from './locale';
import type { ControlSize } from './vocabulary';

export type ColourSwatch = string | {
  /** Hex colour value represented by the swatch. */
  value: string;
  /** Accessible name and tooltip for the swatch. */
  label: string;
};
export interface ColourPickerProps extends Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'size' | 'type'> {
  /** Visible label naming the control. */
  label: string;
  /** Controlled hex colour; only valid colours or an empty string are published. */
  value?: string;
  /** Initial hex colour; defaults to an empty string. */
  defaultValue?: string;
  /** Called with a normalised valid hex colour or an empty string when cleared. */
  onValueChange?: (value: string) => void;
  /** Preset hex colours, optionally paired with accessible labels. */
  swatches: readonly ColourSwatch[];
  /** Adds the browser colour chooser beside the hex field; defaults to false. */
  native?: boolean;
  /** Control size register; defaults to "default". */
  size?: ControlSize;
}
/** A colour is data. Only valid drafts publish a value; an invalid draft stays
 * visible and blocks form submission without overwriting the last valid colour.
 */
export function ColourPicker({ label, value: controlled, defaultValue = '', onValueChange, swatches, native = false, size = 'default', name, form, id: suppliedId, ref, className, disabled: suppliedDisabled, readOnly, required, onChange, ...props }: ColourPickerProps) {
  const auto = useId(); const field = useField(); const id = suppliedId ?? field.id ?? auto; const m = useLocale().messages.forms;
  const input = useRef<HTMLInputElement>(null); const [own, setOwn] = useState(defaultValue); const value = controlled ?? own;
  const [draft, setDraft] = useState<string | null>(null); const text = draft ?? value;
  const disabled = suppliedDisabled ?? field.disabled;
  const invalid = !!text && !normaliseHex(text);
  const change = (next: string) => { if (disabled || readOnly) return; if (controlled === undefined) setOwn(next); onValueChange?.(next); };
  useEffect(() => { input.current?.setCustomValidity(invalid ? m.hexColour : ''); }, [invalid, m]);
  useEffect(() => { setDraft(null); }, [controlled]);
  useEffect(() => {
    const parent = input.current?.form;
    return parent ? onFormReset(parent, () => { setOwn(defaultValue); setDraft(null); }) : undefined;
  }, [defaultValue, form]);
  return <div className={cx('fx-choosing', 'fx-colour-picker', className)} data-size={size} data-disabled={disabled || undefined}>
    <label id={`${id}-label`} className="fx-choosing-label" htmlFor={id}>{label}</label>
    {name && <input type="hidden" name={name} form={form} value={normaliseHex(value) ?? ''} disabled={disabled} />}
    {swatches.length > 0 && <div className="fx-colour-swatches" role="radiogroup" aria-labelledby={`${id}-label`} aria-readonly={readOnly || undefined}>
      {swatches.map(swatch => {
        const colour = normaliseHex(typeof swatch === 'string' ? swatch : swatch.value); if (!colour) return null;
        const title = typeof swatch === 'string' ? swatch : swatch.label; const checked = colour === normaliseHex(value);
        return <label key={colour} className="fx-colour-swatch" title={title} style={{ backgroundColor: colour }} data-ink={swatchInk(colour)} data-disabled={disabled || undefined}>
          <input type="radio" name={`${auto}-swatch`} form={`${auto}-palette`} value={colour} checked={checked} aria-label={title} disabled={disabled} onClick={event => { if (readOnly) event.preventDefault(); }} onChange={() => { if (!readOnly) { change(colour); setDraft(null); } }} />
          {checked && <Icon name="check" />}
        </label>;
      })}
    </div>}
    <div className="fx-colour-fields">
      <input {...props} id={id} ref={node => { input.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} form={form} className="fx-colour-hex" value={text} type="text" spellCheck={false} autoComplete="off" disabled={disabled} readOnly={readOnly} required={required ?? field.required} aria-invalid={invalid || props['aria-invalid'] || field.invalid || undefined} aria-describedby={[props['aria-describedby'], field.hintId, field.errorId, invalid ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined} onChange={event => {
        onChange?.(event); const next = event.target.value; setDraft(next); const valid = normaliseHex(next); if (valid || next === '') change(valid ?? '');
      }} />
      {native && <input className="fx-colour-native" type="color" aria-label={m.customColour(label)} value={normaliseHex(value) ?? '#000000'} disabled={disabled || readOnly} onChange={event => { change(event.target.value.toUpperCase()); setDraft(null); }} />}
    </div>
    {invalid && <p id={`${id}-error`} className="fx-form-error" role="alert"><Icon name="alert" size={14} />{m.hexColour}</p>}
  </div>;
}
