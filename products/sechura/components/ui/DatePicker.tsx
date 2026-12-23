"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ICON_SM } from "./icons";
import { useWeekStart } from "./WeekStart";
import { DEFAULT_WEEK_START, WEEKDAYS, weekOrder, weekStartDay, type WeekStart } from "@/lib/calendar-week";

/**
 * Days are plain YYYY-MM-DD strings throughout, so no time zone can shift one. `range` picks a start and then
 * an end; `withTime` emits a local datetime.
 */
type Range = { start: string; end: string };
type Props = {
  label: string;
  onCancel: () => void;
  initialText?: string;
} & (
  | { mode?: "date"; value: string | null; onCommit: (v: string | null) => void }
  | { mode: "range"; value: Range | null; onCommit: (v: Range | null) => void }
  | { mode: "datetime"; value: string | null; onCommit: (v: string | null) => void }
);

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDay = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parts = (s: string) => { const [y, m, d] = s.split("-").map(Number); return { y: y!, m: m! - 1, d: d! }; };
export function addDays(day: string, n: number): string {
  const { y, m, d } = parts(day);
  const t = new Date(Date.UTC(y, m, d + n));
  return isoDay(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
}
function todayLocal(): string { const t = new Date(); return isoDay(t.getFullYear(), t.getMonth(), t.getDate()); }

const DOW: Record<WeekStart, string> = { sun: "Su", mon: "Mo", tue: "Tu", wed: "We", thu: "Th", fri: "Fr", sat: "Sa" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = MONTHS.map((m) => m.slice(0, 3).toLowerCase());

/** How far back a date typed without a year may still land. */
const RECENT_DAYS = 14;

/**
 * A typed date → YYYY-MM-DD: "2026-10-03", "3/10/2026", "3/10", "3 Oct", "3 October 2026".
 * Without a year it is the next one coming, except that the last 14 days stay in the past.
 */
export function parseDay(text: string, today = todayLocal()): string | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  const ok = (y: number, m: number, d: number) => {
    const t = new Date(Date.UTC(y, m, d));
    return t.getUTCMonth() === m && t.getUTCDate() === d ? isoDay(y, m, d) : null;
  };
  // The first such day from two weeks ago on; 29 February may be some years away.
  const coming = (mo: number, d: number) => {
    const from = addDays(today, -RECENT_DAYS);
    const year = parts(from).y;
    for (let y = year; y <= year + 8; y++) {
      const day = ok(y, mo, d);
      if (day && day >= from) return day;
    }
    return null;
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return ok(+m[1]!, +m[2]! - 1, +m[3]!);
  m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(s);
  if (m) return m[3] ? ok(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2]! - 1, +m[1]!) : coming(+m[2]! - 1, +m[1]!);
  m = /^(\d{1,2})\s+([a-z]{3,})\.?(?:\s+(\d{4}))?$/.exec(s);
  if (m) { const mi = SHORT.indexOf(m[2]!.slice(0, 3)); return mi < 0 ? null : m[3] ? ok(+m[3], mi, +m[1]!) : coming(mi, +m[1]!); }
  return null;
}

export function formatDay(day: string): string {
  const { y, m, d } = parts(day);
  return `${d} ${MONTHS[m]!.slice(0, 3)} ${y}`;
}

export function monthGrid(y: number, m: number, weekStart: WeekStart = DEFAULT_WEEK_START): string[] {
  const first = new Date(Date.UTC(y, m, 1));
  const lead = (first.getUTCDay() - weekStartDay(weekStart) + 7) % 7;
  const start = addDays(isoDay(y, m, 1), -lead);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

function splitDateTime(v: string | null): { day: string | null; time: string } {
  if (!v) return { day: null, time: "09:00" };
  const t = new Date(v);
  return { day: isoDay(t.getFullYear(), t.getMonth(), t.getDate()), time: `${pad(t.getHours())}:${pad(t.getMinutes())}` };
}

export function DatePicker(props: Props) {
  const mode = props.mode ?? "date";
  const initial = mode === "range" ? (props.value as Range | null)?.start ?? null
    : mode === "datetime" ? splitDateTime(props.value as string | null).day : (props.value as string | null);
  const [focus, setFocus] = useState(initial ?? todayLocal());
  const [range, setRange] = useState<{ start: string | null; end: string | null }>(mode === "range" && props.value ? { ...(props.value as Range) } : { start: null, end: null });
  const [time, setTime] = useState(mode === "datetime" ? splitDateTime(props.value as string | null).time : "09:00");
  const [typed, setTyped] = useState(props.initialText ?? (initial ? formatDay(initial) : ""));
  const timeBox = useRef<HTMLInputElement>(null);
  const timeError = useId();
  const validTime = /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(time.trim());
  const [bad, setBad] = useState(false);
  const settled = useRef(false);
  const { y, m } = parts(focus);
  const weekStart = useWeekStart();
  const days = useMemo(() => monthGrid(y, m, weekStart), [y, m, weekStart]);
  const today = todayLocal();

  const done = (fn: () => void) => { if (settled.current) return; settled.current = true; fn(); };
  const cancel = () => done(props.onCancel);
  function pick(day: string) {
    if (mode === "date") return done(() => (props.onCommit as (v: string | null) => void)(day));
    if (mode === "datetime") {
      // Date rolls excess minutes and hours into another day. Never save a different slot.
      if (!validTime) { timeBox.current?.focus(); return; }
      const [hour, minute] = time.trim().split(":").map(Number);
      const { y: yy, m: mm, d } = parts(day);
      const at = new Date(yy, mm, d, hour!, minute!);
      return done(() => (props.onCommit as (v: string | null) => void)(at.toISOString()));
    }
    // range: the first pick starts it, the second ends it (in either order).
    if (!range.start || range.end) { setRange({ start: day, end: null }); setFocus(day); return; }
    const [a, b] = day < range.start ? [day, range.start] : [range.start, day];
    done(() => (props.onCommit as (v: Range | null) => void)({ start: a, end: b }));
  }
  const clear = () => done(() => (props.onCommit as (v: null) => void)(null));
  // A click away (the floating box closing) keeps a date typed by hand, or a new time, as Enter would; one that
  // can't be read, or nothing typed, leaves the value as it was.
  const byHand = useRef(false);
  const latest = useRef({ typed, time, pick });
  latest.current = { typed, time, pick };
  useEffect(() => () => {
    if (settled.current || !byHand.current || mode === "range") return;
    const { typed: t, time: tm, pick: p } = latest.current;
    const d = parseDay(t);
    const was = mode === "datetime" ? splitDateTime(props.value as string | null) : { day: initial, time: tm };
    if (d && (d !== was.day || tm !== was.time)) p(d);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function onGridKey(e: KeyboardEvent) {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) { e.preventDefault(); setFocus(addDays(focus, step[e.key]!)); }
    else if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      const { y: yy, m: mm, d } = parts(focus);
      const t = new Date(Date.UTC(yy, mm + (e.key === "PageDown" ? 1 : -1), 1));
      const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
      setFocus(isoDay(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last)));
    } else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); pick(focus); }
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
  }
  function onTyped(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault(); e.stopPropagation();
    if (!typed.trim()) return clear();
    const d = parseDay(typed);
    if (!d) return setBad(true);
    setBad(false);
    pick(d);
  }
  const shift = (n: number) => { const t = new Date(Date.UTC(y, m + n, 1)); setFocus(isoDay(t.getUTCFullYear(), t.getUTCMonth(), 1)); };
  const selected = (d: string) => (mode === "range" ? d === range.start || d === range.end : d === initial);
  const inRange = (d: string) => mode === "range" && !!range.start && !!range.end && d > range.start && d < range.end;

  return (
    <div className="sx-date" onKeyDown={onKey}>
      <input className="sx-date-typed" aria-label={props.label} aria-invalid={bad || undefined} placeholder={mode === "range" ? (range.start && !range.end ? "Pick the end date" : "Pick the start date") : "Type a date, e.g. 3 Oct"}
        value={typed} onChange={(e) => { byHand.current = true; setTyped(e.target.value); setBad(false); const d = parseDay(e.target.value); if (d) setFocus(d); }} onKeyDown={onTyped} autoFocus data-autofocus="" />
      {bad && <p className="sx-date-error" role="alert">That isn't a date this can read. Try 3 Oct or 2026-10-03.</p>}
      <div className="sx-date-head">
        <button type="button" className="sx-icon-btn" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft {...ICON_SM} aria-hidden /></button>
        <span className="sx-date-month" aria-live="polite">{MONTHS[m]} {y}</span>
        <button type="button" className="sx-icon-btn" aria-label="Next month" onClick={() => shift(1)}><ChevronRight {...ICON_SM} aria-hidden /></button>
      </div>
      <div role="grid" aria-label={`${MONTHS[m]} ${y}`} className="sx-date-grid" tabIndex={0} onKeyDown={onGridKey}
        aria-activedescendant={`sx-day-${focus}`}>
        <div role="row" className="sx-date-row">
          {weekOrder(weekStart).map((i) => <span key={i} role="columnheader" className="sx-date-dow">{DOW[WEEKDAYS[i]!]}</span>)}
        </div>
        {[0, 1, 2, 3, 4, 5].map((w) => (
          <div role="row" key={w} className="sx-date-row">
            {days.slice(w * 7, w * 7 + 7).map((d) => (
              <span key={d} id={`sx-day-${d}`} role="gridcell" aria-selected={selected(d)} className="sx-date-day"
                data-outside={parts(d).m !== m || undefined} data-today={d === today || undefined} data-focus={d === focus || undefined}
                data-between={inRange(d) || undefined} aria-label={formatDay(d)}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(d)}>
                {parts(d).d}
              </span>
            ))}
          </div>
        ))}
      </div>
      {mode === "datetime" && (
        <>
          <label className="sx-date-time">Time
            <input ref={timeBox} className="sx-date-typed" aria-label={`${props.label} time`}
              aria-invalid={!validTime || undefined} aria-describedby={validTime ? undefined : timeError}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                if (typed.trim()) onTyped(e);
                else { e.preventDefault(); e.stopPropagation(); setBad(true); }
              }} placeholder="09:00" value={time} onChange={(e) => { byHand.current = true; setTime(e.target.value); }} />
          </label>
          {!validTime && <p className="sx-date-error" id={timeError} role="alert">Use a time from 00:00 to 23:59, like 09:30.</p>}
        </>
      )}
      <div className="sx-picker-foot sx-date-quick">
        <button type="button" className="sx-quick" onClick={() => (mode === "range" ? (setFocus(today), pick(today)) : pick(today))}>Today</button>
        {mode !== "range" && <button type="button" className="sx-quick" onClick={() => pick(addDays(today, 1))}>Tomorrow</button>}
        {mode !== "range" && <button type="button" className="sx-quick" onClick={() => pick(addDays(today, 7))}>Next week</button>}
        <span className="wl-spacer" />
        {props.value && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={clear}>Clear</button>}
      </div>
    </div>
  );
}
