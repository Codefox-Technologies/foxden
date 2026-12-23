"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { Field, useField } from './Form';
import { Input } from './inputs';
import type { ControlSize } from './vocabulary';
import { Icon } from './icons';
import { Calendar } from './Calendar';
import { Popover, PopoverContent, PopoverTrigger } from './Popover';
import { onFormReset } from './form-reset';
import { dateProblem, formatDate, parseDate, parseTime, stepTime, timeProblem, type DateFormat } from './date-parse';
import { localeWeekStart } from './locale-defaults';
import { useLocale, useToday } from './locale';
import { orderRange, periodOptions, periodRange, rangeAllowed, type DateBounds, type DateRange } from './calendar-grid';

/**
 * Dates post ISO days, times HH:MM, date-times business wall time. Native controls render on the server and stay
 * on coarse pointers; on fine pointers a typed field and hidden ISO value take over after hydration.
 */
type NativeInput = Omit<ComponentProps<'input'>, 'type' | 'size' | 'value' | 'defaultValue' | 'min' | 'max' | 'step'>;
export interface DateInputProps extends NativeInput, DateBounds {
  /** Optional field label; omit to use an enclosing Field. */
  label?: ReactNode;
  /** Field guidance displayed when label is supplied. */
  hint?: ReactNode;
  /** Controlled ISO day; TimeInput uses HH:MM and DateTimeField uses YYYY-MM-DDTHH:MM wall time. */
  value?: string;
  /** Initial value in the same format as value; defaults to an empty string. */
  defaultValue?: string;
  /** Called with a valid value in the component format, or an empty string when cleared. */
  onValueChange?: (value: string) => void;
  /** Typed date display format; defaults to "dd/mm/yyyy". */
  format?: DateFormat;
  /** Shows a clear action when a value is set; defaults to false. */
  clearable?: boolean;
  /** Control size register; defaults to "default". */
  size?: ControlSize;
}
export interface DatePickerProps extends DateInputProps {
  /** First weekday, from 0 (Sunday) to 6 (Saturday); defaults to the locale's own, which is 1 (Monday) in en-GB. */
  weekStartsOn?: number;
  /** Today as YYYY-MM-DD; otherwise calculated in timeZone. */
  today?: string;
  /** IANA time zone used to determine today; defaults to the LocaleProvider's, else the viewer's own (the server renders UTC and hydration moves the mark). */
  timeZone?: string;
  /** Locale for calendar labels; defaults to the LocaleProvider's, else "en-GB". */
  locale?: string;
}
export interface TimeInputProps extends Omit<DateInputProps, 'format' | 'disabledDates'> {
  /** Keyboard and native time increment in minutes; defaults to 15. */
  step?: number;
}

function useCoarsePointer() {
  const [native, setNative] = useState(true);
  useEffect(() => {
    const query = window.matchMedia('(pointer: coarse)');
    const change = () => setNative(query.matches);
    change(); query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return native;
}

function TypedField({ picker, time, label: _label, hint: _hint, value, defaultValue = '', onValueChange,
  format = 'dd/mm/yyyy', clearable = false, min, max, disabledDates, size = 'default', weekStartsOn, today, timeZone, locale,
  step = 15, ref, className, name, id: suppliedId, disabled: suppliedDisabled, required: suppliedRequired, readOnly,
  onChange, onBlur, onKeyDown, 'aria-invalid': invalid, 'aria-describedby': describedBy, ...props
}: DatePickerProps & { picker?: boolean; time?: boolean; step?: number }) {
  const field = useField();
  const words = useLocale().messages.dates;
  const auto = useId(), id = suppliedId ?? field.id ?? auto;
  const errorId = `${id}-date-error`;
  const disabled = suppliedDisabled ?? field.disabled;
  const required = suppliedRequired ?? field.required;
  const native = useCoarsePointer();
  const parse = (text: string) => time ? parseTime(text) : parseDate(text, format);
  const show = (iso: string) => time ? iso : formatDate(iso, format);
  const [own, setOwn] = useState(defaultValue);
  const current = value ?? own;
  const [draft, setDraft] = useState(() => show(current));
  const [visited, setVisited] = useState(false);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const check = (text: string) => {
    const error = time ? timeProblem(text, { min, max }, words) : dateProblem(text, format, min, max, words);
    const parsed = parse(text);
    return error || (!time && parsed && !rangeAllowed({ from: parsed }, { min, max, disabledDates }) ? words.dateUnavailable : '');
  };
  const problem = check(draft);
  const parsed = parse(draft);
  // A controlled parent can decline an edit; the posted value stays its value.
  const posted = problem ? '' : current;
  const commit = (next: string) => {
    if (value === undefined) setOwn(next);
    if (next !== current) onValueChange?.(next);
  };
  const choose = (next: string) => {
    setDraft(show(next)); commit(next); setVisited(false); setOpen(false);
    input.current?.setCustomValidity(''); input.current?.focus();
  };
  useEffect(() => { setDraft(show(current)); }, [current, format]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { input.current?.setCustomValidity(problem); }, [problem, native]);
  const latest = useRef({ value, defaultValue, format }); latest.current = { value, defaultValue, format };
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    return onFormReset(form, () => {
      const next = latest.current.value ?? latest.current.defaultValue;
      if (latest.current.value === undefined) setOwn(next);
      setDraft(time ? next : formatDate(next, latest.current.format));
      setVisited(false); setOpen(false);
    });
  }, [time]);
  const text = native ? current : draft;
  return <div className={cx('fx-date-field', className)}>
    <Popover open={open} onOpenChange={setOpen}>
      <Input {...props} ref={node => { input.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }}
        id={id} type={native ? time ? 'time' : 'date' : 'text'} inputMode={native ? props.inputMode : time || format !== 'D MMM YYYY' ? 'numeric' : 'text'}
        size={size} value={text} name={native ? name : undefined} form={props.form}
        min={native ? min : undefined} max={native ? max : undefined} step={native && time ? step * 60 : undefined}
        placeholder={props.placeholder ?? (time ? words.timePlaceholder : format)} autoComplete={props.autoComplete ?? 'off'}
        disabled={disabled} required={required} readOnly={readOnly}
        aria-invalid={invalid ?? (visited && problem ? true : field.invalid || undefined)}
        aria-describedby={[describedBy, visited && problem ? errorId : undefined].filter(Boolean).join(' ') || undefined}
        trailing={<>
          {clearable && current && !readOnly && <button type="button" className="fx-date-action" aria-label={time ? words.clearTime : words.clearDate} disabled={disabled} onClick={() => choose('')}><Icon name="x" /></button>}
          {picker && !native && <PopoverTrigger className="fx-date-action" aria-label={words.chooseDate} disabled={disabled || readOnly}><Icon name="calendar" /></PopoverTrigger>}
        </>}
        onChange={event => {
          onChange?.(event); if (event.defaultPrevented || readOnly) return;
          const raw = event.currentTarget.value;
          const nextDraft = native ? show(raw) : raw;
          const error = check(nextDraft);
          event.currentTarget.setCustomValidity(error);
          setDraft(nextDraft);
          const next = parse(nextDraft);
          if (next !== null && !error) commit(next);
        }}
        onBlur={event => { setVisited(true); if (!problem && parsed !== null) setDraft(show(value ?? parsed)); onBlur?.(event); }}
        onInvalid={event => { setVisited(true); props.onInvalid?.(event); }}
        onKeyDown={event => {
          onKeyDown?.(event);
          if (event.defaultPrevented || event.nativeEvent.isComposing || disabled || readOnly || event.ctrlKey || event.metaKey) return;
          if (picker && !native && event.altKey && event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
          if (time && !event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault(); choose(stepTime(draft, event.key === 'ArrowUp' ? 1 : -1, { step, min, max }));
          }
        }} />
      {picker && <PopoverContent className="fx-date-popover" align="start" aria-label={words.chooseDate}>
        <Calendar value={current} onValueChange={choose} min={min} max={max} disabledDates={disabledDates} weekStartsOn={weekStartsOn} today={today} timeZone={timeZone} locale={locale} size={size} />
      </PopoverContent>}
    </Popover>
    {!native && name && <input type="hidden" name={name} form={props.form} value={posted} disabled={disabled} />}
    {visited && problem && <p className="fx-form-error" id={errorId} role="alert"><Icon name="alert" size={14} />{problem}</p>}
  </div>;
}
function Labelled({ label, hint, ...props }: DatePickerProps & { picker?: boolean; time?: boolean; step?: number }) {
  return label != null ? <Field label={label} hint={hint} id={props.id} disabled={props.disabled} required={props.required}><TypedField {...props} /></Field> : <TypedField {...props} />;
}
/**
 * Accepts a calendar date and posts an ISO day, with native controls on coarse pointers.
 * @property min - Earliest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no lower bound.
 * @property max - Latest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no upper bound.
 * @property disabledDates - ISO days, or a predicate over ISO days, that cannot be selected; omitted allows every day within the bounds.
 */
export function DateInput(props: DateInputProps) { return <Labelled {...props} />; }
/**
 * Adds a keyboard-accessible calendar popover to the typed date field.
 * @property min - Earliest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no lower bound.
 * @property max - Latest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no upper bound.
 * @property disabledDates - ISO days, or a predicate over ISO days, that cannot be selected; omitted allows every day within the bounds.
 */
export function DatePicker(props: DatePickerProps) { return <Labelled {...props} picker />; }
/**
 * Accepts a 24-hour HH:MM value with configurable minute stepping.
 * @property min - Earliest allowed 24-hour time (HH:MM), inclusive; omitted means no lower bound.
 * @property max - Latest allowed 24-hour time (HH:MM), inclusive; omitted means no upper bound.
 */
export function TimeInput(props: TimeInputProps) { return <Labelled {...props} time />; }

export interface DateRangePreset {
  /** Preset identifier used to resolve relative dates, or "custom" for manual selection. */
  value: string;
  /** Preset name displayed on its button or menu item. */
  label: string;
  /** Explicit inclusive ISO date range; otherwise resolved from the preset identifier. */
  range?: DateRange;
}
export interface DateRangePickerProps extends Omit<ComponentProps<'div'>, 'defaultValue' | 'onChange'>, DateBounds {
  /** Accessible group name; defaults to "Date range" (the LocaleProvider's words). */
  label?: string;
  /** Controlled inclusive range of ISO calendar days. */
  value?: DateRange;
  /** Initial inclusive range; defaults to an empty object. */
  defaultValue?: DateRange;
  /** Called with the ordered range after an allowed change. */
  onValueChange?: (value: DateRange) => void;
  /** Quick ranges; defaults to last seven days, this month, last quarter and custom, named in the LocaleProvider's words. */
  presets?: readonly DateRangePreset[];
  /** Base form field name; dates post under .from and .to suffixes. */
  name?: string;
  /** ID of the form that owns the submitted input. */
  form?: string;
  /** Typed date display format; defaults to "dd/mm/yyyy". */
  format?: DateFormat;
  /** First weekday, from 0 (Sunday) to 6 (Saturday); defaults to the locale's own, which is 1 (Monday) in en-GB. */
  weekStartsOn?: number;
  /** Today as YYYY-MM-DD; otherwise calculated in timeZone. */
  today?: string;
  /** IANA time zone used to determine today; defaults to the LocaleProvider's, else the viewer's own (the server renders UTC and hydration corrects it). */
  timeZone?: string;
  /** Locale for calendar labels; defaults to the LocaleProvider's, else "en-GB". */
  locale?: string;
  /** Control size register; defaults to "default". */
  size?: ControlSize;
  /** Disables user interaction. */
  disabled?: boolean;
  /** Keeps the value visible while preventing changes. */
  readOnly?: boolean;
  /** Requires both start and end dates before submission. */
  required?: boolean;
}
const rangePresets = (names: Record<string, string>): readonly DateRangePreset[] => periodOptions(names).filter(o => ['last_7_days', 'this_month', 'last_quarter', 'custom'].includes(o.value));
/**
 * Combines presets, typed endpoints and a calendar to select an inclusive date range.
 * @property min - Earliest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no lower bound.
 * @property max - Latest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no upper bound.
 * @property disabledDates - ISO days, or a predicate over ISO days, that cannot be selected; omitted allows every day within the bounds.
 */
export function DateRangePicker({ label: suppliedLabel, value, defaultValue = {}, onValueChange, presets: suppliedPresets, name, form, format,
  min, max, disabledDates, weekStartsOn: suppliedWeekStart, today: suppliedToday, timeZone, locale, size = 'default', disabled, readOnly, required, className, ...props }: DateRangePickerProps) {
  const context = useLocale(), words = context.messages.dates;
  const weekStartsOn = suppliedWeekStart ?? localeWeekStart(locale ?? context.locale);
  const label = suppliedLabel ?? words.dateRange, presets = suppliedPresets ?? rangePresets(words.periods);
  const [own, setOwn] = useState(defaultValue);
  const current = orderRange(value ?? own);
  const today = useToday(suppliedToday, timeZone);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState('');
  const node = useRef<HTMLInputElement>(null);
  const bounds = { min, max, disabledDates };
  const change = (next: DateRange) => {
    const ordered = orderRange(next);
    if (ordered.from && !rangeAllowed(ordered, bounds)) { setError(words.rangeUnavailable); return; }
    setError('');
    if (value === undefined) setOwn(ordered);
    onValueChange?.(ordered);
  };
  const latest = useRef({ value, defaultValue }); latest.current = { value, defaultValue };
  useEffect(() => node.current?.form ? onFormReset(node.current.form, () => {
    if (latest.current.value === undefined) setOwn(latest.current.defaultValue);
    setError(''); setCustom(false);
  }) : undefined, []);
  const presetRange = (preset: DateRangePreset) => preset.range ?? periodRange(preset.value, today, weekStartsOn);
  const customActive = custom || !!(current.from && !presets.some(preset => {
    const range = presetRange(preset);
    return preset.value !== 'custom' && range.from === current.from && range.to === current.to;
  }));
  return <div {...props} className={cx('fx-date-range', className)} role={props.role ?? 'group'} aria-label={props['aria-label'] ?? label}>
    {presets.length > 0 && <div className="fx-date-presets" role="group" aria-label={words.datePresets}>{presets.map(preset => {
      const range = presetRange(preset);
      const active = preset.value === 'custom' ? customActive : !customActive && !!range.from && range.from === current.from && range.to === current.to;
      return <button type="button" className="fx-date-preset" key={preset.value} title={preset.label} aria-pressed={active} disabled={disabled || readOnly || preset.value !== 'custom' && !rangeAllowed(range, bounds)} onClick={() => {
        setCustom(preset.value === 'custom'); if (preset.value !== 'custom') change(range);
      }}><span className="fx-date-preset-label">{preset.label}</span></button>;
    })}</div>}
    <div className="fx-date-pair">
      <DateInput ref={node} name={name ? `${name}.from` : undefined} label={words.rangeFrom} value={current.from ?? ''} onValueChange={from => { setCustom(true); change({ ...current, from: from || undefined }); }} min={min} max={max} disabledDates={disabledDates} format={format} size={size} disabled={disabled} readOnly={readOnly} required={required || !!current.to} form={form} />
      <DateInput name={name ? `${name}.to` : undefined} label={words.rangeTo} value={current.to ?? ''} onValueChange={to => { setCustom(true); change({ ...current, to: to || undefined }); }} min={min} max={max} disabledDates={disabledDates} format={format} size={size} disabled={disabled} readOnly={readOnly} required={required || !!current.from} form={form} />
    </div>
    <Calendar mode="range" value={current} onValueChange={next => { setCustom(true); change(next); }} numberOfMonths={2} min={min} max={max} disabledDates={disabledDates} weekStartsOn={weekStartsOn} today={today} locale={locale} size={size} disabled={disabled} readOnly={readOnly} />
    {error && <p className="fx-form-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
  </div>;
}

export interface DateTimeFieldProps extends Omit<DatePickerProps, 'disabledDates'> {
  /** IANA zone of the business clock the posted wall time is in; defaults to the LocaleProvider's, else "UTC". */
  timeZone?: string;
  /** Keyboard and native time increment in minutes; defaults to 15. */
  step?: number;
  /** Label for the time half; defaults to "Time" (the LocaleProvider's words). */
  timeLabel?: string;
}
/**
 * Combines date and time fields into one submitted business wall-time value.
 * @property min - Earliest allowed local date and time (YYYY-MM-DDTHH:MM), inclusive; omitted means no lower bound.
 * @property max - Latest allowed local date and time (YYYY-MM-DDTHH:MM), inclusive; omitted means no upper bound.
 */
export function DateTimeField({ label: suppliedLabel, hint, value, defaultValue = '', onValueChange, name, timeZone: suppliedZone, step = 15,
  min, max, className, timeLabel: suppliedTimeLabel, ref, today, weekStartsOn, locale, format, clearable, ...props }: DateTimeFieldProps) {
  const context = useLocale(), words = context.messages.dates;
  // The business clock: what the posted wall time means, so it never follows the viewer.
  const timeZone = suppliedZone ?? context.timeZone ?? 'UTC';
  const label = suppliedLabel ?? words.dateAndTime, timeLabel = suppliedTimeLabel ?? words.time;
  const [own, setOwn] = useState(defaultValue);
  const current = value ?? own;
  const [parts, setParts] = useState({ day: current.slice(0, 10), time: current.slice(11, 16) });
  const hidden = useRef<HTMLInputElement>(null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => { setHydrated(true); }, []);
  useEffect(() => {
    // An echoed partial value is empty; keep its draft half until it is completed.
    const combined = parts.day && parts.time ? `${parts.day}T${parts.time}` : '';
    if (value !== undefined && value !== combined) setParts({ day: value.slice(0, 10), time: value.slice(11, 16) });
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef({ value, defaultValue }); latest.current = { value, defaultValue };
  useEffect(() => hidden.current?.form ? onFormReset(hidden.current.form, () => {
    const next = latest.current.value ?? latest.current.defaultValue;
    if (latest.current.value === undefined) setOwn(next);
    setParts({ day: next.slice(0, 10), time: next.slice(11, 16) });
  }) : undefined, []);
  const change = (day: string, time: string) => {
    setParts({ day, time });
    const next = day && time ? `${day}T${time}` : '';
    if (value === undefined) setOwn(next);
    onValueChange?.(next);
  };
  const combined = parts.day && parts.time ? `${parts.day}T${parts.time}` : '';
  // Without script the browser still posts one live datetime-local field.
  if (!hydrated) return <div className={cx('fx-date-time', className)}>
    <Field label={label} hint={hint} id={props.id} disabled={props.disabled} required={props.required}>
      <Input {...props} ref={node => { hidden.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }}
        type="datetime-local" name={name} value={current} min={min} max={max} step={step * 60}
        onValueChange={next => change(next.slice(0, 10), next.slice(11, 16))} />
    </Field>
    <p className="fx-date-hint">{words.clockHint(timeZone.replaceAll('_', ' '))}</p>
  </div>;
  return <div className={cx('fx-date-time', className)}>
    <div className="fx-date-pair">
      <DatePicker {...props} today={today} weekStartsOn={weekStartsOn} locale={locale} format={format} clearable={clearable} ref={ref} label={label} hint={hint} value={parts.day} onValueChange={day => change(day, day ? parts.time : '')} min={min?.slice(0, 10)} max={max?.slice(0, 10)} timeZone={timeZone} required={props.required || !!parts.time} />
      <TimeInput label={timeLabel} value={parts.time} onValueChange={time => change(parts.day, time)} min={parts.day === min?.slice(0, 10) ? min.slice(11, 16) : undefined} max={parts.day === max?.slice(0, 10) ? max.slice(11, 16) : undefined} step={step} size={props.size} disabled={props.disabled} readOnly={props.readOnly} required={props.required || !!parts.day} form={props.form} />
    </div>
    <p className="fx-date-hint">{words.clockHint(timeZone.replaceAll('_', ' '))}</p>
    <input ref={hidden} type="hidden" name={name} form={props.form} value={value ?? combined} disabled={props.disabled} />
  </div>;
}
