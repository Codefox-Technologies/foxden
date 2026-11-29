"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { onFormReset } from './form-reset';
import { addDays, addMonths, clampDate, isDateDisabled, monthWeeks, moveDate, orderRange, pickRange, rangeAllowed, rangeLength, startOfMonth, weekStart, type DateBounds, type DateRange } from './calendar-grid';
import { readingDirection, useLocale, useToday } from './locale';
import { localeWeekStart } from './locale-defaults';
import type { ControlSize } from './vocabulary';

/** Date selection, not an event calendar. Values are ISO calendar days.
 * A range includes both ends and cannot cross a disabled day. Unavailable
 * cells remain arrow-reachable so their full date and state can be announced.
 */
type CalendarBase = Omit<ComponentProps<'div'>, 'defaultValue' | 'onChange'> & DateBounds & {
  /** Posted field name; range mode uses the .from and .to suffixes. */
  name?: string;
  /** ID of the form that owns the submitted input. */
  form?: string;
  /** First weekday, from 0 (Sunday) to 6 (Saturday); defaults to the locale's own, which is 1 (Monday) in en-GB. */
  weekStartsOn?: number;
  /** Today as YYYY-MM-DD; otherwise calculated in timeZone. */
  today?: string;
  /** IANA time zone used to determine today; defaults to the LocaleProvider's, else the viewer's own (the server renders UTC and hydration moves the mark). */
  timeZone?: string;
  /** Locale for calendar labels; defaults to the LocaleProvider's, else "en-GB". */
  locale?: string;
  /** Months shown in frames at least 640 CSS pixels wide, clamped to 1 to 12; defaults to 1. */
  numberOfMonths?: number;
  /** Initial visible month, supplied as an ISO calendar day. */
  defaultMonth?: string;
  /** Control size register; defaults to "default". */
  size?: ControlSize;
  /** Disables date selection and month navigation. */
  disabled?: boolean;
  /** Allows browsing while preventing date selection. */
  readOnly?: boolean;
};
export type CalendarProps = CalendarBase & (
  {
  /** Selection mode; defaults to "single". */
  mode?: 'single';
  /** Controlled ISO day or inclusive DateRange, according to mode. */
  value?: string;
  /** Initial ISO day or range; defaults to an empty selection. */
  defaultValue?: string;
  /** Called with the selected ISO day or inclusive range, according to mode. */
  onValueChange?: (value: string) => void;
} |
  {
  /** Selection mode; defaults to "single". */
  mode: 'range';
  /** Controlled ISO day or inclusive DateRange, according to mode. */
  value?: DateRange;
  /** Initial ISO day or range; defaults to an empty selection. */
  defaultValue?: DateRange;
  /** Called with the selected ISO day or inclusive range, according to mode. */
  onValueChange?: (value: DateRange) => void;
}
);
const useFrameEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Selects an ISO calendar day or inclusive range using a keyboard-accessible month grid.
 * @property min - Earliest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no lower bound.
 * @property max - Latest allowed ISO day (YYYY-MM-DD), inclusive; omitted means no upper bound.
 * @property disabledDates - ISO days, or a predicate over ISO days, that cannot be selected; omitted allows every day within the bounds.
 */
export function Calendar({ mode = 'single', value: controlled, defaultValue, onValueChange, min, max, disabledDates,
  weekStartsOn: suppliedWeekStart, today: suppliedToday, timeZone, locale: suppliedLocale, numberOfMonths = 1, defaultMonth,
  size = 'default', disabled, readOnly, name, form, className, ref, onKeyDown, ...props }: CalendarProps) {
  const context = useLocale(), words = context.messages.dates;
  const locale = suppliedLocale ?? context.locale;
  const weekStartsOn = suppliedWeekStart ?? localeWeekStart(locale);
  const number = new Intl.NumberFormat(locale, { useGrouping: false });
  // A short weekday longer than a day cell holds (Arabic's are whole words)
  // falls back to the narrow form; the full name stays the column's label.
  const weekdayDates = Array.from({ length: 7 }, (_, column) => new Date(`${addDays('2026-10-04', (weekStart(weekStartsOn) + column) % 7)}T12:00Z`));
  const shortDay = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const weekdayStyle = weekdayDates.some(date => [...shortDay.format(date)].length > 4) ? 'narrow' : 'short';
  const today = useToday(suppliedToday, timeZone);
  const [own, setOwn] = useState<string | DateRange>(() => defaultValue ?? (mode === 'range' ? {} : ''));
  const value = controlled ?? own;
  const range = typeof value === 'string' ? {} : orderRange(value);
  const selected = typeof value === 'string' ? value : range.from;
  const initial = clampDate(selected || today, min, max);
  const [focus, setFocus] = useState(initial);
  const [month, setMonth] = useState(startOfMonth(defaultMonth || initial));
  const [width, setWidth] = useState(0);
  const [notice, setNotice] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const frame = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const shouldFocus = useRef(false);
  const id = useId();
  const hidden = useRef<HTMLInputElement>(null);
  const latest = useRef({ controlled, defaultValue, mode, min, max, today });
  latest.current = { controlled, defaultValue, mode, min, max, today };
  useEffect(() => hidden.current?.form ? onFormReset(hidden.current.form, () => {
    const state = latest.current;
    const next = state.controlled ?? state.defaultValue ?? (state.mode === 'range' ? {} : '');
    if (state.controlled === undefined) setOwn(next);
    const day = clampDate((typeof next === 'string' ? next : next.from) || state.today, state.min, state.max);
    setFocus(day); setMonth(startOfMonth(day)); setNotice('');
  }) : undefined, []);
  const months = width >= 640 ? Math.max(1, Math.min(12, Math.trunc(numberOfMonths))) : 1;
  const bounds = { min, max, disabledDates };
  useFrameEffect(() => {
    const element = frame.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const reveal = (day: string) => {
    const dayMonth = startOfMonth(day);
    if (dayMonth < month || dayMonth >= addMonths(month, months)) setMonth(dayMonth);
  };
  useEffect(() => {
    if (!selected) return;
    setFocus(clampDate(selected, min, max));
    setMonth(startOfMonth(clampDate(selected, min, max)));
  }, [selected, min, max]);
  useFrameEffect(() => {
    if (shouldFocus.current) {
      root.current?.querySelector<HTMLButtonElement>(`[data-date="${focus}"][data-in-month="true"]`)?.focus();
      shouldFocus.current = false;
    }
  }, [focus, month, months, focusRequest]);
  // When the frame shrinks, keep the roving cell in the remaining month.
  useEffect(() => { reveal(focus); }, [months]); // eslint-disable-line react-hooks/exhaustive-deps
  // Hydration can move today to the viewer's own day. An untouched calendar
  // moves its roving cell with it when that day is shown, so nothing shifts.
  const shownToday = useRef(today);
  useEffect(() => {
    if (shownToday.current === today) return;
    const day = clampDate(today, min, max);
    if (!selected && focus === clampDate(shownToday.current, min, max) && startOfMonth(day) >= month && startOfMonth(day) < addMonths(month, months)) setFocus(day);
    shownToday.current = today;
  }, [today]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (day: string) => { shouldFocus.current = true; setFocus(day); reveal(day); setFocusRequest(request => request + 1); };
  const pick = (day: string) => {
    if (disabled || readOnly || isDateDisabled(day, bounds)) return;
    if (mode === 'range') {
      const next = pickRange(range, day);
      if (!rangeAllowed(next, bounds)) { setNotice(words.rangeEndUnavailable); return; }
      if (controlled === undefined) setOwn(next);
      (onValueChange as ((range: DateRange) => void) | undefined)?.(next);
    } else {
      if (controlled === undefined) setOwn(day);
      (onValueChange as ((day: string) => void) | undefined)?.(day);
    }
    setNotice('');
  };
  const heading = (day: string) => new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
  const fullDate = (day: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
  const navigate = (amount: number) => {
    const next = clampDate(addMonths(focus, amount), min, max);
    setFocus(next);
    setMonth(startOfMonth(next));
  };
  return <div className="fx-calendar-frame" ref={frame}>
    <div {...props} ref={node => { root.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }}
      className={cx('fx-calendar', className)} data-size={size} data-disabled={disabled || undefined} data-readonly={readOnly || undefined}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || !(event.target as HTMLElement).hasAttribute('data-date')) return;
        const next = moveDate(focus, event.key, { weekStartsOn, shiftKey: event.shiftKey, min, max, direction: readingDirection(event.currentTarget) });
        if (next !== null) { event.preventDefault(); event.stopPropagation(); go(next); }
      }}>
      <div className="fx-calendar-nav">
        <button className="fx-date-action" type="button" aria-label={words.previousMonth} disabled={disabled || !!(min && month <= startOfMonth(min))} onClick={() => navigate(-1)}><Icon name="chevron-left" /></button>
        <span className={months > 1 ? "fx-visually-hidden" : "fx-calendar-title"} aria-live="polite" aria-atomic="true">{months > 1 ? words.monthSpan(heading(month), heading(addMonths(month, months - 1))) : heading(month)}</span>
        <button className="fx-date-action" type="button" aria-label={words.nextMonth} disabled={disabled || !!(max && addMonths(month, months - 1) >= startOfMonth(max))} onClick={() => navigate(1)}><Icon name="chevron-right" /></button>
      </div>
      <div className="fx-calendar-months">
        {Array.from({ length: months }, (_, index) => {
          const shown = addMonths(month, index), titleId = `${id}-${index}`;
          return <div className="fx-calendar-month" key={shown}>
            <span id={titleId} className={months > 1 ? 'fx-calendar-title' : 'fx-visually-hidden'}>{heading(shown)}</span>
            <div className="fx-calendar-grid" role="grid" aria-labelledby={titleId} aria-multiselectable={mode === 'range' || undefined} aria-readonly={readOnly || undefined} aria-disabled={disabled || undefined}>
              <div className="fx-calendar-week" role="row">{weekdayDates.map((date, column) =>
                <span className="fx-calendar-weekday" role="columnheader" key={column} aria-label={new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(date)}>{new Intl.DateTimeFormat(locale, { weekday: weekdayStyle, timeZone: 'UTC' }).format(date)}</span>)}</div>
              {monthWeeks(shown, weekStartsOn).map((week, row) => <div className="fx-calendar-week" role="row" key={row}>{week.map(({ iso, inMonth }) => {
                const off = disabled || isDateDisabled(iso, bounds);
                const inRange = !!(range.from && range.to && iso >= range.from && iso <= range.to);
                const end = mode === 'single' ? iso === value : iso === range.from || iso === range.to;
                // Multi-month grids omit duplicate out-of-month dates from the accessibility tree.
                const duplicate = months > 1 && !inMonth;
                return <div className="fx-calendar-cell" role="gridcell" key={iso} aria-selected={!duplicate && (end || inRange)} aria-disabled={off || undefined} data-range={inRange && !duplicate || undefined} data-end={end && !duplicate || undefined}>
                  <button type="button" className="fx-calendar-day" data-date={iso} data-in-month={inMonth} data-out={!inMonth || undefined}
                    data-today={iso === today || undefined} data-selected={end || undefined} data-duplicate={duplicate || undefined}
                    aria-hidden={duplicate || undefined} aria-disabled={off || undefined} aria-current={iso === today ? 'date' : undefined}
                    aria-label={off ? words.unavailableDay(fullDate(iso)) : fullDate(iso)} tabIndex={!disabled && iso === focus && inMonth ? 0 : -1}
                    data-autofocus={iso === focus && inMonth ? '' : undefined}
                    onFocus={() => setFocus(iso)} onClick={() => { if (!off && !readOnly) { go(iso); pick(iso); } }}>
                    {number.format(Number(iso.slice(8)))}
                  </button>
                </div>;
              })}</div>)}
            </div>
          </div>;
        })}
      </div>
      <input ref={hidden} type="hidden" form={form} name={name ? mode === 'range' ? `${name}.from` : name : undefined} value={selected ?? ''} disabled={disabled} />
      {mode === 'range' && name && <input type="hidden" form={form} name={`${name}.to`} value={range.to ?? ''} disabled={disabled} />}
      <div className="fx-calendar-foot">
        <button type="button" className="fx-date-preset" disabled={disabled || readOnly || isDateDisabled(today, bounds)} onClick={() => { go(today); pick(today); }}>{words.today}</button>
        <span className="fx-date-hint" role="status">{notice || (mode === 'range' ? rangeLength(range) ? words.rangeDays(rangeLength(range)) : range.from ? words.chooseEndDate : words.chooseStartDate : '')}</span>
      </div>
    </div>
  </div>;
}
