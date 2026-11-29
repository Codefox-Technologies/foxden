"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { Select } from "@brand/react/controls";
import { displayDateFormat } from "@/common/date-format";
import { addDays, monthGrid, readDay, showDay, splitIso } from "@/common/date-input";
import { normalizeImportedAmount } from "@/common/money";
import { zoneInWords, zoneToday } from "@/common/time-zone";
import { daysIntoWeek, weekdaysInOrder } from "@/common/week-start";
import { cn as cx } from "@/lib/utils";
import styles from "./fields.module.css";

/**
 * The fields a dialog asks for most that the browser draws badly: a date that
 * reads in the instance's `date_format` (a native date input reads in the
 * browser's, and "dd/mm/yyyy --:--" when empty), a date and time on the
 * 24-hour clock in the business zone, and an amount with its currency as one
 * control. Each posts exactly what the native control it replaces posted
 * (`YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`, the amount text), so no action changes.
 * Inside `Field`, the label's `id` and `aria-describedby` reach the text box.
 */

type Aria = { id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean | "true" | "false"; "aria-label"?: string };

/** Two letters a column, Sunday first by weekday number; drawn from the team's first day (`weekdaysInOrder`). */
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const monthName = (year: number, month: number) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));

/** A month to pick a day from: arrows walk the days, Page Up/Down the months. */
function Calendar({ value, min, max, onPick, clearable }: { value: string; min?: string; max?: string; onPick: (iso: string) => void; clearable: boolean }) {
  const t = useTranslations("common.fields");
  const today = zoneToday();
  const [focus, setFocus] = useState(() => value || (max && today > max ? max : min && today < min ? min : today));
  const shown = splitIso(focus) ?? splitIso(today)!;
  const grid = monthGrid(shown.year, shown.month);
  const outside = (iso: string) => Boolean((min && iso < min) || (max && iso > max));
  const gridRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) gridRef.current?.querySelector<HTMLElement>(`[data-iso="${focus}"]`)?.focus();
  }, [focus]);
  const go = (iso: string) => {
    moved.current = true;
    setFocus(iso);
  };
  const month = (step: number) => {
    const d = new Date(Date.UTC(shown.year, shown.month - 1 + step, 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return `${d.toISOString().slice(0, 8)}${String(Math.min(shown.day, last)).padStart(2, "0")}`;
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, string> = {
      ArrowLeft: addDays(focus, -1),
      ArrowRight: addDays(focus, 1),
      ArrowUp: addDays(focus, -7),
      ArrowDown: addDays(focus, 7),
      PageUp: month(-1),
      PageDown: month(1),
      Home: addDays(focus, -daysIntoWeek(new Date(`${focus}T00:00:00Z`).getUTCDay())),
      End: addDays(focus, 6 - daysIntoWeek(new Date(`${focus}T00:00:00Z`).getUTCDay())),
    };
    if (!(event.key in step)) return;
    event.preventDefault();
    go(step[event.key]!);
  };
  return (
    <div className={styles.calendar}>
      <div className={styles.calHead}>
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={t("previousMonth")} onClick={() => go(month(-1))}>
          <ChevronLeft size={16} aria-hidden />
        </button>
        <span className={styles.calTitle} aria-live="polite">
          {monthName(shown.year, shown.month)}
        </span>
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={t("nextMonth")} onClick={() => go(month(1))}>
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>
      <div ref={gridRef} role="grid" aria-label={monthName(shown.year, shown.month)} className={styles.calGrid} onKeyDown={keys}>
        {weekdaysInOrder().map((day) => (
          <span key={day} role="columnheader" className={styles.weekday}>
            {WEEKDAYS[day]}
          </span>
        ))}
        {grid.map(({ iso, inMonth }) => (
          <button
            key={iso}
            type="button"
            role="gridcell"
            data-iso={iso}
            data-autofocus={iso === focus ? "" : undefined}
            tabIndex={iso === focus ? 0 : -1}
            aria-selected={iso === value}
            aria-label={showDay(iso, "D MMM YYYY")}
            data-today={iso === today ? "" : undefined}
            data-out={inMonth ? undefined : ""}
            disabled={outside(iso)}
            className={styles.day}
            onClick={() => onPick(iso)}
          >
            {Number(iso.slice(8))}
          </button>
        ))}
      </div>
      <div className={styles.calFoot}>
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={outside(today)} onClick={() => onPick(today)}>
          {t("today")}
        </button>
        {clearable && value ? (
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => onPick("")}>
            {t("clear")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Reset with its form: React 19 resets a `<form action>` after it submits. */
function useFormReset(input: React.RefObject<HTMLInputElement | null>, reset: () => void) {
  const latest = useRef(reset);
  latest.current = reset;
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const onReset = () => latest.current();
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [input]);
}

type DateFieldProps = Aria & {
  /** Posts the day as `YYYY-MM-DD` under this name, as `<input type="date">` did. */
  name?: string;
  defaultValue?: string;
  /** Controlled: the day, and what to do when it changes. */
  value?: string;
  onValueChange?: (iso: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  /** Take the focus when the dialog opens. */
  autoFocus?: boolean;
  className?: string;
};

/**
 * A day, typed in the instance's format or picked from a month. What was typed
 * is read on the fly, so Enter submits what is in the box; text that is not a
 * day, or a day outside `min`/`max`, refuses the submit with the reason under
 * the field.
 */
export function DateField({ name, defaultValue = "", value, onValueChange, min, max, required, disabled, autoFocus, className, ...aria }: DateFieldProps) {
  const t = useTranslations("common.fields");
  const format = displayDateFormat();
  const [own, setOwn] = useState(defaultValue);
  const iso = value ?? own;
  const [text, setText] = useState(() => showDay(iso, format));
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement>(null);

  // A controlled day changed from outside: the box follows.
  useEffect(() => {
    if (value !== undefined && readDay(text, format) !== value) setText(showDay(value, format));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const commit = (next: string) => {
    if (value === undefined) setOwn(next);
    onValueChange?.(next);
  };
  useFormReset(box, () => {
    setOwn(defaultValue);
    setText(showDay(defaultValue, format));
  });

  const typed = readDay(text, format);
  const problem =
    typed === null
      ? t("dateFormat", { format })
      : typed && min && typed < min
        ? t("dateFrom", { date: showDay(min, format) })
        : typed && max && typed > max
          ? t("dateUntil", { date: showDay(max, format) })
          : "";
  useEffect(() => box.current?.setCustomValidity(problem), [problem]);

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <div className={cx("fx-input", styles.date, className)} data-date-field="" data-disabled={disabled ? "" : undefined}>
          <input
            ref={box}
            {...aria}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder={format}
            value={text}
            required={required}
            disabled={disabled}
            data-autofocus={autoFocus ? "" : undefined}
            className={styles.bare}
            onChange={(event) => {
              setText(event.target.value);
              const day = readDay(event.target.value, format);
              if (day !== null && day !== iso) commit(day);
            }}
            onBlur={() => typed && setText(showDay(typed, format))}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && event.altKey) {
                event.preventDefault();
                setOpen(true);
              }
            }}
          />
          <PopoverTrigger className={styles.pick} aria-label={t("chooseDate")} title={t("chooseDate")} disabled={disabled}>
            <CalendarDays size={16} aria-hidden />
          </PopoverTrigger>
        </div>
        <PopoverContent align="end" className={styles.panel} aria-label={t("chooseDate")}>
          <Calendar
            value={iso}
            min={min}
            max={max}
            clearable={!required}
            onPick={(day) => {
              commit(day);
              setText(showDay(day, format));
              setOpen(false);
              box.current?.focus();
            }}
          />
        </PopoverContent>
      </Popover>
      {name ? <input type="hidden" name={name} value={iso} disabled={disabled} /> : null}
    </>
  );
}

const SLOTS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

/**
 * A day and a time on the 24-hour clock, in the business zone, posting
 * `YYYY-MM-DDTHH:MM` as `<input type="datetime-local">` did. One without the
 * other refuses the submit; `zoneHint()` says which clock in plain words.
 */
export function DateTimeField({
  name,
  defaultValue = "",
  value,
  onValueChange,
  min,
  max,
  required,
  disabled,
  autoFocus,
  ...aria
}: Omit<DateFieldProps, "className">) {
  const t = useTranslations("common.fields");
  const [own, setOwn] = useState(defaultValue);
  const current = value ?? own;
  const [day, setDay] = useState(current.slice(0, 10));
  const [time, setTime] = useState(current.slice(11, 16));
  const hidden = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (value === undefined) return;
    setDay(value.slice(0, 10));
    setTime(value.slice(11, 16));
  }, [value]);
  useFormReset(hidden, () => {
    setOwn(defaultValue);
    setDay(defaultValue.slice(0, 10));
    setTime(defaultValue.slice(11, 16));
  });
  const combined = day && time ? `${day}T${time}` : "";
  const update = (nextDay: string, nextTime: string) => {
    setDay(nextDay);
    setTime(nextTime);
    const next = nextDay && nextTime ? `${nextDay}T${nextTime}` : "";
    if (value === undefined) setOwn(next);
    onValueChange?.(next);
  };
  const half = Boolean(day) !== Boolean(time);
  useEffect(() => timeRef.current?.setCustomValidity(half ? (day ? t("pickTime") : t("pickDate")) : ""), [half, day, t]);
  const slots = time && !SLOTS.includes(time) ? [...SLOTS, time].sort() : SLOTS;
  return (
    <div className={styles.dateTime} data-field="">
      <DateField
        {...aria}
        value={day}
        // Clearing the day clears its time too: neither means anything alone.
        onValueChange={(next) => update(next, next ? time : "")}
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        required={required}
        disabled={disabled}
        autoFocus={autoFocus}
      />
      <Select ref={timeRef} aria-label={t("time")} value={time} onChange={(event) => update(day, event.target.value)} disabled={disabled} className={styles.time}>
        <option value="" disabled>
          {t("noTime")}
        </option>
        {slots.map((slot) => (
          <option key={slot} value={slot}>
            {slot}
          </option>
        ))}
      </Select>
      <input ref={hidden} type="hidden" name={name} value={combined} disabled={disabled} />
    </div>
  );
}

/** "Dubai time (GMT+4)": the clock a date and time field is read on, for its hint. */
export function useZoneHint(): string {
  const t = useTranslations("common.fields");
  return useMemo(() => t("zone", zoneInWords()), [t]);
}

/** Spaces between thousands, as the app prints money ("12 500.50"); text that is not an amount is left alone. */
function groupAmount(text: string): string {
  if (!/^\s*-?[\d\s.,]+\s*$/.test(text)) return text;
  const plain = normalizeImportedAmount(text);
  if (!/^-?\d+(\.\d*)?$/.test(plain)) return text;
  const [whole, frac] = plain.split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return frac === undefined ? grouped : `${grouped}.${frac}`;
}

/**
 * An amount and its currency as one field. The amount groups its thousands
 * when you leave it and posts the text (`parseAmountToCentimes` reads "12 500"),
 * the currency is a picker when there is a choice and a label when the
 * currency is fixed (a payout is in the deal's).
 */
export function MoneyField({
  name,
  defaultValue = "",
  currencyName,
  currencies,
  defaultCurrency,
  currency,
  onCurrencyChange,
  required,
  autoFocus,
  placeholder = "0",
  ...aria
}: Aria & {
  name: string;
  defaultValue?: string;
  /** With `currencies`, a picker posting under this name. */
  currencyName?: string;
  currencies?: string[];
  defaultCurrency?: string;
  /** A fixed currency, shown and not posted. */
  currency?: string;
  onCurrencyChange?: (currency: string) => void;
  required?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const t = useTranslations("common.fields");
  return (
    <div className={cx("fx-input", styles.money)} data-money-field="">
      <input
        {...aria}
        name={name}
        defaultValue={groupAmount(defaultValue)}
        inputMode="decimal"
        autoComplete="off"
        placeholder={placeholder}
        required={required}
        data-autofocus={autoFocus ? "" : undefined}
        className={styles.bare}
        onChange={(event) => {
          const ok = /^\s*-?[\d\s.,]*\s*$/.test(event.target.value);
          event.target.setCustomValidity(ok ? "" : t("amount"));
        }}
        onBlur={(event) => {
          event.currentTarget.value = groupAmount(event.currentTarget.value);
        }}
      />
      {currencies && currencyName ? (
        <select
          name={currencyName}
          defaultValue={defaultCurrency}
          aria-label={t("currency")}
          className={styles.currency}
          onChange={(event) => onCurrencyChange?.(event.target.value)}
        >
          {currencies.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
      ) : currency ? (
        <span className={styles.currencyFixed}>{currency}</span>
      ) : null}
    </div>
  );
}

/**
 * Two to four exclusive choices in a form (a call or an email; a note, a
 * meeting or a call), as the view switch's tray draws them. Radios underneath,
 * so the choice posts under `name` and the arrow keys move it.
 */
export function Choices<T extends string>({
  name,
  label,
  options,
  value,
  onChange,
}: {
  name: string;
  label: string;
  options: ReadonlyArray<{ value: T; label: ReactNode; icon?: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={styles.choices}>
      {options.map((option) => (
        <label key={option.value} className={styles.choice} data-on={option.value === value ? "" : undefined}>
          <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)} />
          {option.icon}
          {option.label}
        </label>
      ))}
    </div>
  );
}
