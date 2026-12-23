"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Segmented } from "@/packages/brand/react/Filter";
import { ICON } from "@/components/ui/icons";
import type { Id } from "@/lib/core/types";
import { localDay, movedItem, shiftFromKey, shiftValues, spanOf, valuesForSpan, type DatedFields } from "@/lib/ui/dated-model";
import type { CalendarData, DatedItem } from "@/lib/ui/view-data";
import { toast } from "@/packages/brand/react/Toaster";
import { useDatedItems, type MoveDates } from "../dated";
import { useLive } from "@/lib/ui/live";
import { useSettle } from "@/components/dnd/settle";
import type { CalendarEngine, CalendarHandle, CalendarViewName, EngineEvent } from "./engine-types";
import { loadCalendarEngine } from "./load-engine";
import { EngineFailed, EngineWait } from "../EngineWait";
import { useClock } from "@/components/shell/WorkspaceContext";
import { CALENDAR_DAY, dayWindow, weekStartDay } from "@/lib/core/workspace/clock";
import { shortDate } from "@codefox/shared/format/index.ts";

/**
 * The calendar view (C11) on EventCalendar (MIT; see docs/licences.md).
 * Records come from the server (listRecords, per visible window); a drop or
 * resize is one setDates write. Keyboard: every event is a button (Tab to
 * it, Enter opens the record); Alt+←/→ moves it a day and Alt+↑/↓ a week;
 * the toolbar switches to a plain list view.
 */
type Props = {
  data: CalendarData;
  canEdit: boolean;
  onOpen: (id: Id) => void;
  move: MoveDates;
  /** Events for another window (YYYY-MM-DD, `to` exclusive), or null on failure. */
  load: (from: string, to: string) => Promise<CalendarData | null>;
  /** Injected in tests; the real one (./engine.ts) is loaded on mount. */
  engine?: CalendarEngine;
  /** Creates a record dated `day` (the month view's add-here); resolves true when it was made. */
  onAdd?: (day: string, title: string, values: Record<string, unknown>) => Promise<boolean>;
  noun?: string;
  filter?: ViewFilter;
};

// Evaluated before the page hydrates, so the engine starts loading early.
if (typeof window !== "undefined") loadCalendarEngine().catch(() => {}); // the view asks again, and says so

const VIEWS: Array<{ value: CalendarViewName; label: string }> = [
  { value: "dayGridMonth", label: "Month" }, { value: "timeGridWeek", label: "Week" }, { value: "listMonth", label: "List" },
];

const MODE_VIEW: Record<NonNullable<CalendarData["mode"]>, CalendarViewName> = { month: "dayGridMonth", week: "timeGridWeek", list: "listMonth" };

export const HELP = "Tab to an event and press Enter to open it. Alt with the arrow keys moves it: left and right by a day, up and down by a week.";

export function toEngineEvent(item: DatedItem, canEdit: boolean, canResize: boolean, landed = false): EngineEvent {
  const { start, end } = spanOf(item);
  return {
    id: item.id, title: item.title, displayId: item.displayId, start, end, allDay: item.allDay,
    startEditable: canEdit, durationEditable: canEdit && canResize, classNames: ["sx-ev", `sx-ev-${item.colour ?? "accent"}`, ...(landed ? ["sx-ev-landed"] : [])],
    ...(item.colour ? { backgroundColor: `var(--wl-colour-${item.colour}-fill)`, textColor: `var(--wl-colour-${item.colour}-on)` } : {}),
  };
}

/**
 * EventCalendar measures every event it lays out in a day cell, so a month of 1,000 events took 4 s to paint.
 * Past this many a day shows "+N more", which opens that day as a list.
 */
// A week day past 6 stacks its events into slivers nobody can read.
export const PER_DAY: Readonly<Record<string, number>> = { dayGridMonth: 4, timeGridWeek: 6 };
const MORE = "more:";

export function capPerDay(events: EngineEvent[], view: string): EngineEvent[] {
  const max = PER_DAY[view];
  if (!max) return events;
  const byDay = new Map<string, EngineEvent[]>();
  for (const e of events) {
    const k = localDay(e.start);
    const list = byDay.get(k);
    if (list) list.push(e); else byDay.set(k, [e]);
  }
  const out: EngineEvent[] = [];
  for (const [day, list] of byDay) {
    if (list.length <= max) { out.push(...list); continue; }
    list.sort((a, b) => a.start.getTime() - b.start.getTime());
    out.push(...list.slice(0, max - 1));
    const start = new Date(`${day}T00:00:00`);
    out.push({ id: `${MORE}${day}`, title: `+${list.length - max + 1} more`, start, end: new Date(start.getTime() + 86_400_000), allDay: true, startEditable: false, durationEditable: false, classNames: ["sx-ev-more"] });
  }
  return out;
}

/** The create values for a record dated `day`, where the start field can take a bare date. */
export function dayValues(data: Pick<CalendarData, "startField" | "endField">, day: string): Record<string, unknown> | null {
  const s = data.startField;
  if (s.type === "date_range") return { [s.key]: { start: day, end: day } };
  if (s.type !== "date") return null;
  return { [s.key]: day, ...(data.endField?.type === "date" ? { [data.endField.key]: day } : {}) };
}

export function legendOf(items: readonly DatedItem[]): Array<{ key: string; label: string; colour: string }> {
  const seen = new Map<string, { key: string; label: string; colour: string; order: number }>();
  for (const i of items) if (i.stage && i.colour && !seen.has(i.stage.key)) seen.set(i.stage.key, { key: i.stage.key, label: i.stage.label, colour: i.colour, order: i.stage.order });
  return [...seen.values()].sort((a, b) => a.order - b.order).map(({ key, label, colour }) => ({ key, label, colour }));
}

export function CalendarView({ data, canEdit, onOpen, move, load, engine, onAdd, noun = "record", filter }: Props) {
  const fields: DatedFields = { start: data.startField, end: data.endField };
  const canResize = data.startField.type === "date_range" || !!data.endField;
  const { items, setItems, moveTo: moveDated } = useDatedItems(data.items, fields, move);
  const [landed, settle] = useSettle(700);
  const moveTo = async (id: Id, values: Record<string, unknown>) => { const ok = await moveDated(id, values); settle(id); return ok; };
  // Every event shown is watched, the windows loaded since included, so one that stops being readable is
  // `revoked` like one of the first window's.
  useLive({}, useMemo(() => items.map((i) => i.id), [items]));
  const [range, setRange] = useState({ from: data.from, to: data.to, truncated: data.truncated });
  const [announce, setAnnounce] = useState("");
  const opensOn = MODE_VIEW[data.mode ?? "month"];
  const [view, setView] = useState<string>(opensOn);
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState<{ day: string; top: number; left: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const canAdd = !!onAdd && canEdit && !!dayValues(data, "2000-01-01");
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<CalendarHandle | null>(null);
  const clock = useClock();
  // The engine's callbacks outlive renders, so they read the latest state through refs, the date fields too.
  const live = useRef({ items, range, canEdit, onOpen, moveTo, load, canAdd, fields });
  live.current = { items, range, canEdit, onOpen, moveTo, load, canAdd, fields };

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    void (engine ? Promise.resolve(engine) : loadCalendarEngine()).then((eng) => {
      if (cancelled || !host.current) return;
      handle.current = eng.mount(host.current, {
        events: capPerDay(live.current.items.map((i) => toEngineEvent(i, canEdit, canResize)), "dayGridMonth"),
        date: dayWithin(data.from, data.to),
        editable: canEdit,
        firstDay: weekStartDay(clock.weekStart), day: dayWindow(clock.hours, CALENDAR_DAY),
        onClick: (id) => (id.startsWith(MORE) ? handle.current?.showDay(id.slice(MORE.length)) : live.current.onOpen(id)),
        onChange: (id, start, end) => {
          const item = live.current.items.find((i) => i.id === id);
          return item ? live.current.moveTo(id, valuesForSpan(live.current.fields, item, start, end)) : Promise.resolve(false);
        },
        onRange: (start, end, v, t) => { setView(v); setTitle(t); setAdding(null); void fetchWindow(localDay(start), localDay(end)); },
        onDayClick: (day, cell) => openAdd(day, cell),
        onEventMount: (id, el) => {
          if (id.startsWith(MORE)) { el.setAttribute("aria-label", `${el.textContent ?? "More"} on ${id.slice(MORE.length)}: show the day`); return; }
          const item = live.current.items.find((i) => i.id === id);
          el.dataset.recordId = id;
          if (item) el.setAttribute("aria-label", `${item.displayId} ${item.title}, ${describe(item)}`);
          // A chip cut short in a crowded month says what it is on hover.
          if (item) el.title = `${item.title} (${item.displayId}), ${describe(item)}`;
        },
      });
      if (opensOn !== "dayGridMonth") handle.current.setView(opensOn);
      setReady(true);
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; handle.current?.destroy(); handle.current = null; };
  }, [engine, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  function openAdd(day: string, cell: HTMLElement) {
    if (!live.current.canAdd || !host.current) return;
    addFrom.current = cell;
    escaped.current = false;
    const box = host.current.getBoundingClientRect(), c = cell.getBoundingClientRect();
    setAdding({ day, top: c.top - box.top + 26, left: Math.min(c.left - box.left + 4, box.width - 284) });
  }
  // The engine answers a mouse's press on a day but not a finger's tap, so a tap on a day of the month (not on
  // one of its events) opens the box itself.
  function onTap(e: MouseEvent<HTMLDivElement>) {
    if ((e.nativeEvent as PointerEvent).pointerType !== "touch" || view !== "dayGridMonth") return;
    const t = e.target as HTMLElement;
    const cell = t.closest<HTMLElement>(".ec-day:not(.ec-other-month)");
    const day = cell?.querySelector("time")?.getAttribute("datetime");
    if (cell && day && !t.closest(".ec-event")) openAdd(day.slice(0, 10), cell);
  }

  useEffect(() => { if (ready) handle.current?.setView(opensOn); }, [opensOn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { handle.current?.setEvents(capPerDay(items.map((i) => toEngineEvent(i, canEdit, canResize, i.id === landed)), view)); }, [items, canEdit, canResize, view, landed]);

  const displayed = useRef({ from: data.from, to: data.to });
  const request = useRef(0);
  // A server refresh brings the initial window back. Keep the engine on the dates the person navigated to.
  useEffect(() => {
    request.current++;
    const { from, to } = displayed.current;
    const initial = { from: data.from, to: data.to, truncated: data.truncated };
    setRange(initial);
    if (from < data.from || to > data.to || (data.truncated && (from !== data.from || to !== data.to)))
      void fetchWindow(from, to, true);
  }, [data.items, data.from, data.to, data.truncated]); // eslint-disable-line react-hooks/exhaustive-deps

  async function fetchWindow(from: string, to: string, force = false) {
    displayed.current = { from, to };
    const number = ++request.current;
    const w = live.current.range;
    // A truncated window holds only its earliest records: a narrower view inside it (a week, a
    // day) asks again for its own range rather than showing the cut as empty days.
    if (!force && !w.truncated && from >= w.from && to <= w.to) return;
    const res = await live.current.load(from, to);
    if (request.current !== number) return;
    if (!res) return void toast("Couldn't load that part of the calendar.", { tone: "danger" });
    setRange({ from: res.from, to: res.to, truncated: res.truncated });
    setItems(res.items);
  }

  async function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const days = shiftFromKey(e);
    if (!days || !canEdit) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-record-id]");
    const item = el && items.find((i) => i.id === el.dataset.recordId);
    if (!item) return;
    e.preventDefault();
    const values = shiftValues(fields, item, days);
    if (await moveTo(item.id, values)) {
      setAnnounce(`${item.displayId} moved to ${describe(movedItem(fields, item, values))}.`);
      // The engine re-renders the event; put focus back on it.
      requestAnimationFrame(() => host.current?.querySelector<HTMLElement>(`[data-record-id="${item.id}"]`)?.focus());
    }
  }

  const sending = useRef(false);
  /** The day the add box opened on: Escape gives it focus back (it takes focus only then). */
  const addFrom = useRef<HTMLElement | null>(null);
  /** Escape was pressed: the box's blur as focus leaves it must not add what was typed. */
  const escaped = useRef(false);
  const cancelAdd = () => {
    escaped.current = true;
    setAdding(null);
    const cell = addFrom.current;
    if (cell?.isConnected) { cell.tabIndex = -1; cell.focus({ preventScroll: true }); }
  };
  async function addOnDay(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const t = String(new FormData(e.currentTarget).get("title") ?? "").trim();
    const values = adding && dayValues(data, adding.day);
    if (!t || !adding || !values || !onAdd || sending.current) return;
    sending.current = true;
    const made = await onAdd(adding.day, t, values).finally(() => { sending.current = false; });
    if (made) {
      setAdding(null);
      await fetchWindow(live.current.range.from, live.current.range.to, true);
    }
  }

  const segValue = view.startsWith("list") ? "listMonth" : view;
  const legend = legendOf(items);
  return (
    <section className="wl-calendar" aria-label={`Calendar by ${data.startField.name}`}>
      <p className="fx-sr-only" id="wl-calendar-help">{HELP}</p>
      {range.truncated && <Alert className="sx-view-note" tone="warning" size="sm">This window has more records than a calendar shows at once. Narrow the filter to see them all.</Alert>}
      {items.length === 0 && (filter ? <NoMatch strip filter={filter} what=" in these dates" />
        : ready && <Alert className="sx-view-note" tone="info" size="sm">Nothing in these dates yet. A record shows here once it has a {data.startField.name.toLowerCase()}.</Alert>)}
      <div className="sx-cal-bar">
        <div className="sx-cal-nav">
          <button type="button" className="sx-icon-btn" aria-label="Previous" onClick={() => handle.current?.step(-1)}><ChevronLeft {...ICON} aria-hidden /></button>
          <button type="button" className="sx-icon-btn" aria-label="Next" onClick={() => handle.current?.step(1)}><ChevronRight {...ICON} aria-hidden /></button>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => handle.current?.today()}>Today</button>
        </div>
        <h2 className="sx-cal-title" aria-live="polite">{title}</h2>
        {canAdd && view === "dayGridMonth" && <span className="sx-cal-hint">Pick a day to add a {noun.toLowerCase()}</span>}
        <Segmented size="sm" label="Calendar view" value={segValue} options={VIEWS}
          onValueChange={(v) => handle.current?.setView(v as CalendarViewName)} />
      </div>
      <div className="sx-cal-frame">
        <div ref={host} className="wl-calendar-host" data-addable={canAdd && view === "dayGridMonth" ? "" : undefined}
          aria-describedby="wl-calendar-help" onKeyDown={(e) => void onKeyDown(e)} onClick={onTap} />
        {failed ? <EngineFailed what="calendar" onRetry={() => setTries((n) => n + 1)} /> : !ready && <EngineWait kind="calendar" />}
        {adding && (
          <form className="sx-cal-add sx-float" style={{ top: adding.top, left: Math.max(0, adding.left) }} onSubmit={(e) => void addOnDay(e)}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); cancelAdd(); } }}>
            <Plus {...ICON} aria-hidden className="sx-quick-add-icon" />
            <input name="title" className="sx-quick-add-input" autoFocus aria-label={`New ${noun.toLowerCase()} on ${adding.day}`}
              placeholder={`New ${noun.toLowerCase()} on ${shortDate(`${adding.day}T00:00:00`)}`}
              onBlur={(e) => {
                const form = e.currentTarget.form;
                if (sending.current || escaped.current || form?.contains(e.relatedTarget as Node | null)) return;
                if (e.currentTarget.value.trim()) form?.requestSubmit(); else setAdding(null);
              }} />
            <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm">Add</button>
          </form>
        )}
      </div>
      {legend.length > 1 && (
        <ul className="sx-legend" aria-label="What the colours mean">
          {legend.map((l) => <li key={l.key}><span className="sx-legend-dot" data-colour={l.colour} aria-hidden />{l.label}</li>)}
        </ul>
      )}
      <p className="fx-sr-only" aria-live="polite">{announce}</p>
    </section>
  );
}

function dayWithin(from: string, to: string): string {
  // The window is the month widened by a week either side: its middle is in the month.
  const mid = (Date.parse(from) + Date.parse(to)) / 2;
  return new Date(mid).toISOString().slice(0, 10);
}

// One formatter each: toLocaleString builds a new one for every event the engine mounts.
let dayFmt: Intl.DateTimeFormat | null = null, timeFmt: Intl.DateTimeFormat | null = null;
function describe(item: DatedItem): string {
  const f = item.allDay
    ? (dayFmt ??= new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }))
    : (timeFmt ??= new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }));
  const fmt = (s: string) => f.format(new Date(item.allDay ? `${s}T00:00:00` : s));
  return item.end && item.end !== item.start ? `${fmt(item.start)} to ${fmt(item.end)}` : fmt(item.start);
}
