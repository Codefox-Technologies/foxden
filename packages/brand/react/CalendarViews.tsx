"use client";

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { clockTime, formatDate } from '../../shared/src/format/index';
import { cx } from './cx';
import { Tag, type TagHue } from './Marks';
import { AvatarStack } from './Avatar';
import { NowTag } from './Now';
import { Icon, type IconName } from './icons';
import type { StatusTone } from './vocabulary';
import { ListGroup } from './List';
import { Popover, PopoverContent, PopoverTrigger } from './Popover';
import { todayInZone } from './date-parse';
import { useLocale } from './locale';
import type { CalendarMessages } from './messages/calendar';
import { addDays } from './calendar-grid';
import { eventsOnDay, layoutEvents, monthCells, nowPosition, weekDays, type CalendarInstant, type CalendarInterval } from './calendar-layout';

/** Read-only event data, with local or controlled selection. The product owns
 * fetching, navigation and the clock. All-day end dates are exclusive.
 * Each kind has a text label and a category hue, never a status or accent.
 * All views use the same details popover and selection callback.
 */
export type CalendarEventTone = StatusTone;
const TONE_ICONS: Record<CalendarEventTone, IconName> = { success: 'check', warning: 'clock', danger: 'alert', info: 'info' };
// The stylesheet's tone words, which kept the old spellings.
const TONE_ATTRIBUTE: Partial<Record<CalendarEventTone, string>> = { success: 'good', warning: 'warn' };
export interface CalendarEvent extends CalendarInterval {
  /** Visible meeting name. */
  title: string;
  /** Category label and tag hue shared by every view, and an optional decorative glyph for the kind (a building for External), drawn on its tags and leading a month event's time in place of the hue's dot. */
  kind: { label: string; hue: TagHue; icon?: ReactNode };
  /** Attendees displayed as faces in details and agenda rows. */
  people?: ComponentProps<typeof AvatarStack>['people'];
  /** Content displayed in the event details popover. */
  details?: ReactNode;
  /** Marks the event as cancelled; defaults to false. */
  cancelled?: boolean;
  /** Prevents event activation; defaults to false. */
  disabled?: boolean;
  /** Decorative glyph after the time, such as the notetaker's bot or a lock; say what it means in outcome or details. */
  icon?: ReactNode;
  /** Decorative glyph before the title, such as the lock on a private meeting, so it can sit beside a status glyph; say what it means in details. */
  titleIcon?: ReactNode;
  /** Outcome word after the time, such as "Not admitted" or "Won't join"; also read aloud. */
  outcome?: string;
  /** Status tone of the outcome word, drawn with its glyph and never the accent; needs outcome. */
  tone?: CalendarEventTone;
  /** Makes the event a link to its record, drawn as its name alone (with `lead` before it) and with no details popover; a record on a day rather than a meeting at a time. */
  href?: string;
  /** Content before the name of a linked event, such as the owner's face. */
  lead?: ReactNode;
  /** May be dragged to another day of a MonthView that takes `onMoveEvent`. */
  movable?: boolean;
}
export interface CalendarViewProps extends Omit<ComponentProps<'div'>, 'onSelect' | 'defaultValue'> {
  /** Meeting intervals; all-day end dates are exclusive. */
  events: readonly CalendarEvent[];
  /** IANA time zone used for dates and the hourly grid; defaults to LocaleProvider's zone, else UTC. */
  timeZone?: string;
  /** Caller-supplied clock instant; omitted to hide the now line and past state. */
  now?: CalendarInstant;
  /** Controlled selected event ID, or null for no selection. */
  selectedId?: string | null;
  /** Initial local selection; defaults to null. */
  defaultSelectedId?: string | null;
  /** Called with an event when it is opened. */
  onSelect?: (event: CalendarEvent) => void;
  /** Overrides the event details content in its popover. */
  renderDetails?: (event: CalendarEvent) => ReactNode;
  /** Accessible view name; defaults to the view-specific calendar or agenda label. */
  label?: string;
  /** Prevents event activation; defaults to false. */
  disabled?: boolean;
  /** Renders non-interactive events; defaults to false. */
  readOnly?: boolean;
  /** Announces loading and prevents event activation; defaults to false. */
  loading?: boolean;
  /** Content shown when the view has no events. */
  empty?: ReactNode;
  /** An entry after the kinds in the legend, naming a glyph the events draw, such as the notetaker's bot and "Notetaker will join". Drawn only while the legend is. */
  legendExtra?: ReactNode;
}
interface Selection {
  selected: string | null;
  select: (event: CalendarEvent) => void;
  timeZone: string;
  /** The provider's locale, which every date, weekday and time is written in. */
  locale: string;
  m: CalendarMessages;
  now?: CalendarInstant;
  disabled?: boolean;
  readOnly?: boolean;
  renderDetails?: (event: CalendarEvent) => ReactNode;
}
function useSelection({ selectedId, defaultSelectedId = null, onSelect, timeZone, now, disabled, readOnly, loading, renderDetails }: CalendarViewProps): Selection {
  const [own, setOwn] = useState(defaultSelectedId);
  const context = useLocale();
  return { selected: selectedId === undefined ? own : selectedId, timeZone: timeZone ?? context.timeZone ?? 'UTC', locale: context.locale, m: context.messages.calendar, now, disabled: disabled || loading, readOnly, renderDetails, select: event => {
    if (disabled || loading || readOnly || event.disabled) return;
    if (selectedId === undefined) setOwn(event.id);
    onSelect?.(event);
  } };
}
function timeRange(event: CalendarEvent, { timeZone, locale, m }: Selection) {
  return event.allDay ? m.allDay : m.timeRange(clockTime(event.start, { timeZone, locale }), clockTime(event.end, { timeZone, locale }));
}
function dateLabel(date: string, locale: string) { return formatDate(`${date}T12:00:00Z`, { timeZone: 'UTC', locale }); }
function weekday(date: string, locale: string) { return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${date}T12:00:00Z`)); }
/** A day of the month in the locale's own digits. */
function dayNumber(date: string, locale: string) { return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`)); }
function today(now: CalendarInstant | undefined, timeZone: string) { return now !== undefined && Number.isFinite(+new Date(now)) ? todayInZone(timeZone, new Date(now)) : undefined; }
/** Kinds come from every event passed; each count is the events this view shows. */
function Legend({ events, shown, m, extra }: { events: readonly CalendarEvent[]; shown: readonly CalendarEvent[]; m: CalendarMessages; extra?: ReactNode }) {
  const kinds = [...new Map(events.map(event => [event.kind.label, event.kind])).values()];
  return kinds.length ? <div className="fx-calendar-legend" role="group" aria-label={m.eventKinds}>{kinds.map(kind => <Tag key={kind.label} hue={kind.hue} size="sm" icon={kind.icon}>{kind.label}<span className="fx-calendar-legend-count">{shown.filter(event => event.kind.label === kind.label).length}</span></Tag>)}{extra != null && <span className="fx-calendar-legend-extra">{extra}</span>}</div> : null;
}
function unique(events: readonly CalendarEvent[]) { return [...new Map(events.map(event => [event.id, event])).values()]; }
/** What a draggable linked event tells the view that holds it. */
interface Drag { dragging: boolean; start: () => void; end: () => void }
function EventButton({ event, selection, short, agenda, month, style, drag }: { event: CalendarEvent; selection: Selection; short?: boolean; agenda?: boolean; month?: boolean; style?: ComponentProps<'button'>['style']; drag?: Drag }) {
  const { m, locale } = selection;
  if (event.href !== undefined) {
    const movable = !!drag && !!event.movable && !selection.readOnly && !selection.disabled;
    return <div className="fx-calendar-event-frame" style={style}>
      <Link href={event.href} scroll={false} className="fx-calendar-event" data-link="" data-hue={event.kind.hue} data-month={month || undefined} data-agenda={agenda || undefined} data-dragging={drag?.dragging || undefined} data-movable={movable || undefined}
        title={event.title} aria-label={`${event.title}, ${event.kind.label}`} draggable={movable} onDragStart={movable ? () => drag!.start() : undefined} onDragEnd={movable ? () => drag!.end() : undefined}>
        {event.lead != null && <span className="fx-calendar-event-lead" aria-hidden="true">{event.lead}</span>}
        <span className="fx-calendar-event-title">{event.title}</span>
      </Link>
    </div>;
  }
  const range = timeRange(event, selection);
  const past = selection.now !== undefined && (event.allDay ? String(event.end) <= (today(selection.now, selection.timeZone) ?? '') : +new Date(event.end) < +new Date(selection.now));
  const start = event.allDay ? m.allDay : clockTime(event.start, { timeZone: selection.timeZone, locale });
  const outcome = event.outcome ? <span className="fx-calendar-event-outcome" data-tone={event.tone && (TONE_ATTRIBUTE[event.tone] ?? event.tone)}>{event.tone && <Icon name={TONE_ICONS[event.tone]} size={12} />}{event.outcome}</span> : null;
  const status = event.icon != null || outcome ? <span className="fx-calendar-event-status">{event.icon != null && <span className="fx-calendar-event-icon" aria-hidden="true">{event.icon}</span>}{outcome}</span> : null;
  // Title first in every view; the time and status follow, quieter.
  const title = <span className="fx-calendar-event-title">{event.titleIcon != null && <span className="fx-calendar-event-title-icon" aria-hidden="true">{event.titleIcon}</span>}{event.title}</span>;
  const content = month
    ? <>{title}<span className="fx-calendar-event-meta">{event.kind.icon != null ? <span className="fx-calendar-event-kind" aria-hidden="true">{event.kind.icon}</span> : <span className="fx-calendar-event-dot" aria-hidden="true" />}<span className="fx-calendar-event-start">{start}</span>{status}</span></>
    : <>{title}{!short && <span className="fx-calendar-event-meta"><span className="fx-calendar-event-range">{range}</span><span className="fx-calendar-event-start">{start}</span>{!agenda && status}</span>}{agenda && <>{status}<Tag hue={event.kind.hue} size="sm" icon={event.kind.icon}>{event.kind.label}</Tag>{event.people && <AvatarStack people={event.people} max={3} />}</>}</>;
  const said = m.eventSaid(event.title, event.kind.label, range, event.outcome, !!event.cancelled);
  const shared = { className: 'fx-calendar-event', 'data-hue': event.kind.hue, 'data-selected': selection.selected === event.id || undefined, 'data-past': past || undefined, 'data-cancelled': event.cancelled || undefined, 'data-short': short || undefined, 'data-agenda': agenda || undefined, 'data-month': month || undefined, 'aria-label': said, title: m.eventTitle(event.title, range, event.outcome), 'aria-current': selection.selected === event.id ? 'true' as const : undefined };
  const body = selection.readOnly ? <div {...shared}>{content}</div> : <Popover><PopoverTrigger asChild><button type="button" {...shared} disabled={selection.disabled || event.disabled} onClick={() => selection.select(event)}>{content}</button></PopoverTrigger>
    <PopoverContent className="fx-calendar-details" aria-label={event.title}>
      <h3>{event.title}</h3><p>{m.eventWhen(event.allDay ? dateLabel(String(event.start), locale) : formatDate(event.start, { timeZone: selection.timeZone, locale }), range)}</p>
      <Tag hue={event.kind.hue} icon={event.kind.icon}>{event.kind.label}</Tag>
      {outcome && <p>{outcome}</p>}
      {event.cancelled && <p>{m.cancelled}</p>}
      {event.people && <AvatarStack people={event.people} />}
      {selection.renderDetails?.(event) ?? event.details}
    </PopoverContent>
  </Popover>;
  return <div className="fx-calendar-event-frame" style={style}>{body}</div>;
}

export interface CalendarEventBlockProps extends Omit<CalendarViewProps, 'events'> {
  /** Meeting rendered as a standalone block with the same details as a calendar. */
  event: CalendarEvent;
}
/** One meeting block for compact previews, with local or controlled selection. */
export function CalendarEventBlock({ event, className, children, ...options }: CalendarEventBlockProps) {
  const { timeZone, now, selectedId, defaultSelectedId, onSelect, renderDetails, disabled, readOnly, loading, empty, label, legendExtra: _extra, ...props } = options;
  const selection = useSelection({ ...options, events: [event] });
  return <div {...props} className={cx('fx-calendar-block', className)} aria-label={label} aria-busy={loading || undefined}><EventButton event={event} selection={selection} />{children}</div>;
}
function MoreEvents({ events, date, selection }: { events: readonly CalendarEvent[]; date: string; selection: Selection }) {
  if (!events.length) return null;
  const { m, locale } = selection;
  return <Popover><PopoverTrigger className="fx-calendar-more" disabled={selection.disabled} aria-label={m.moreEvents(events.length, dateLabel(date, locale))}>{m.moreShort(events.length)}</PopoverTrigger>
    <PopoverContent className="fx-calendar-details" aria-label={m.moreEventsOn(dateLabel(date, locale))}><h3>{dateLabel(date, locale)}</h3>
      <div className="fx-calendar-more-list">{events.map(event => <EventButton key={event.id} event={event} selection={selection} />)}</div>
    </PopoverContent>
  </Popover>;
}
export interface WeekViewProps extends CalendarViewProps {
  /** Any ISO calendar date in the requested week. */
  weekStart: string;
  /** First weekday from Sunday (0) to Saturday (6); defaults to Monday (1). */
  weekStartsOn?: number;
  /** Initial scroll hour in local time, clamped to 0 through 23; defaults to 8. */
  workingHour?: number;
  /** Maximum visible all-day events per day; defaults to 3. */
  maxAllDay?: number;
}
export interface DayViewProps extends CalendarViewProps {
  /** ISO calendar date to display. */
  date: string;
  /** Initial scroll hour in local time, clamped to 0 through 23; defaults to 8. */
  workingHour?: number;
  /** Maximum visible all-day events per day; defaults to 3. */
  maxAllDay?: number
}
const useFrameEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
function TimeView({ days, workingHour = 8, maxAllDay = 3, ...options }: CalendarViewProps & { days: string[]; workingHour?: number; maxAllDay?: number }) {
  const { events, timeZone: _zone, now, selectedId, defaultSelectedId, onSelect, renderDetails, disabled, readOnly, loading, empty, label: givenLabel, legendExtra, children, className, ...props } = options;
  const selection = useSelection(options);
  const { timeZone, locale, m } = selection;
  const label = givenLabel ?? m.meetingCalendar;
  const scroll = useRef<HTMLDivElement>(null);
  const first = days[0];
  useFrameEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const place = () => {
      // Tabs keep panels mounted while hidden. Wait for real geometry, then
      // account for all-day rows while leaving the sticky day head visible.
      if (!node.clientHeight) return false;
      const hours = node.querySelector<HTMLElement>('.fx-calendar-hours');
      const head = node.querySelector<HTMLElement>('.fx-calendar-zone');
      if (!hours) return false;
      node.scrollTop += hours.getBoundingClientRect().top - node.getBoundingClientRect().top - (head?.offsetHeight ?? 0) + Math.max(0, Math.min(23, workingHour)) * 60;
      return true;
    };
    if (place() || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (place()) observer.disconnect(); });
    observer.observe(node);
    return () => observer.disconnect();
  }, [first, workingHour]);
  const currentDay = today(now, timeZone);
  const shown = unique(days.flatMap(date => { const lane = eventsOnDay(events, date, timeZone); return [...lane.allDay, ...lane.timed]; }));
  // The now tag sits in the hour gutter, clear of event text; today's lane keeps the hairline.
  const nowAt = now === undefined ? null : days.map(date => nowPosition(now, date, timeZone)).find(position => position !== null) ?? null;
  const nowMinute = nowAt === null ? null : nowAt * 1440;
  return <div {...props} className={cx('fx-calendar-view', className)} aria-label={label} aria-busy={loading || undefined}>
    <Legend events={events} shown={shown} m={m} extra={legendExtra} />
    {loading ? <p className="fx-calendar-empty" role="status">{m.loadingMeetings}</p> : !shown.length && <p className="fx-calendar-empty">{empty ?? m.noMeetingsInRange}</p>}
    <div ref={scroll} className="fx-calendar-scroll" role="region" aria-label={m.hourlySchedule(label, timeZone)} tabIndex={0}>
      <div className="fx-calendar-time-grid" style={{ gridTemplateColumns: `64px repeat(${days.length}, minmax(112px, 1fr))`, minWidth: 64 + days.length * 112 }}>
        <div className="fx-calendar-zone" title={timeZone}>{timeZone.split('/').at(-1)!.replaceAll('_', ' ')}</div>
        {days.map(date => <div key={`head-${date}`} className="fx-calendar-day-head" data-today={date === currentDay || undefined}><span>{weekday(date, locale)}</span><time dateTime={date} aria-current={date === currentDay ? 'date' : undefined}>{dayNumber(date, locale)}</time></div>)}
        <div className="fx-calendar-all-day-label">{m.allDay}</div>
        {days.map(date => {
          const items = eventsOnDay(events, date, timeZone).allDay;
          const max = Math.max(0, Math.trunc(maxAllDay));
          return <div key={`all-${date}`} className="fx-calendar-all-day" role="group" aria-label={m.allDayOn(dateLabel(date, locale))}>
            {items.slice(0, max).map(event => <EventButton key={event.id} event={event} selection={selection} short />)}
            <MoreEvents date={date} events={items.slice(max)} selection={selection} />
          </div>;
        })}
        <div className="fx-calendar-hours" aria-hidden="true">
          {Array.from({ length: 24 }, (_, hour) => <span key={hour} data-covered={nowMinute !== null && nowMinute > hour * 60 - 8 && nowMinute < hour * 60 + 29 || undefined}>{clockTime(`2026-01-01T${String(hour).padStart(2, '0')}:00:00Z`, { timeZone: 'UTC', locale })}</span>)}
          {nowAt !== null && <span className="fx-calendar-now-tag" style={{ top: `${nowAt * 100}%` }}><NowTag>{clockTime(now, { timeZone, locale })}</NowTag></span>}
        </div>
        {days.map(date => {
          const position = now === undefined ? null : nowPosition(now, date, timeZone);
          return <div key={date} className="fx-calendar-day-track" role="group" aria-label={dateLabel(date, locale)}>
            {layoutEvents(events, date, timeZone, 24).map(block => <EventButton key={block.event.id} event={block.event} selection={selection} short={block.endMinute - block.startMinute < 48}
              style={{ position: 'absolute', top: `${block.startMinute / 1440 * 100}%`, height: `${(block.endMinute - block.startMinute) / 1440 * 100}%`, insetInlineStart: `calc(${block.offset * 100}% + 2px)`, width: `calc(${block.width * 100}% - 4px)`, zIndex: block.stack }} />)}
            {position !== null && <div className="fx-calendar-now" role="img" aria-label={m.nowAt(clockTime(now, { timeZone, locale }))} style={{ top: `${position * 100}%` }} />}
          </div>;
        })}
      </div>
    </div>{children}
  </div>;
}
/** A week of local-time lanes with side-by-side overlaps and an all-day row. */
export function WeekView({ weekStart, weekStartsOn = 1, ...props }: WeekViewProps) { return <TimeView {...props} days={weekDays(weekStart, weekStartsOn)} />; }
/** A single local day with hourly lanes and an all-day row. */
export function DayView({ date, ...props }: DayViewProps) { return <TimeView {...props} days={[date]} />; }

export interface MonthViewProps extends CalendarViewProps {
  /** Month to display as YYYY-MM or an ISO calendar date. */
  month: string;
  /** First weekday from Sunday (0) to Saturday (6); defaults to Monday (1). */
  weekStartsOn?: number;
  /** Maximum visible events per cell, capped at 3; defaults to 3. */
  maxEvents?: number;
  /** Shows only the week that starts on this ISO date, every event in full and the cells tall (a week of records rather than a month of meetings). The month is the one that holds it. */
  week?: string;
  /** Draws the legend of event kinds; defaults to true. Off where every event is the same kind. */
  legend?: boolean;
  /** Called when a movable, linked event is dropped on a day other than its own. The view does not move it: the page does, and passes the events again. */
  onMoveEvent?: (event: CalendarEvent, date: string) => void;
}
/** A month grid that fills its frame, with compact event chips and an overflow
 * details list. Under a 640px frame it is the month's agenda instead. */
export function MonthView(options: MonthViewProps) {
  const { month, weekStartsOn = 1, maxEvents = 3, week, legend = true, onMoveEvent, events, timeZone: _zone, now, selectedId, defaultSelectedId, onSelect, renderDetails, disabled, readOnly, loading, empty, label: givenLabel, legendExtra, className, children, ...props } = options;
  const selection = useSelection(options);
  const { timeZone, locale, m } = selection;
  const label = givenLabel ?? m.monthCalendar;
  const all = monthCells(events, month, timeZone, weekStartsOn, week ? Number.MAX_SAFE_INTEGER : Math.min(3, maxEvents));
  const first = week ? Math.max(0, Math.floor(all.findIndex(cell => cell.date === week) / 7)) * 7 : 0;
  const cells = week ? all.slice(first, first + 7) : all;
  const days = cells.filter(cell => (week || cell.inMonth) && cell.events.length);
  const currentDay = today(now, timeZone);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const carried = dragged ? events.find(event => event.id === dragged) : undefined;
  const dragFor = (event: CalendarEvent): Drag | undefined => onMoveEvent ? { dragging: dragged === event.id, start: () => setDragged(event.id), end: () => { setDragged(null); setOver(null); } } : undefined;
  const homeOf = (event: CalendarEvent) => event.allDay ? String(event.start).slice(0, 10) : undefined;
  return <div {...props} className={cx('fx-calendar-view', className)} aria-label={label} aria-busy={loading || undefined}>
    {legend && <Legend events={events} shown={unique(days.flatMap(cell => cell.events))} m={m} extra={legendExtra} />}
    {loading ? <p role="status" className="fx-calendar-empty">{m.loadingMeetings}</p> : !days.length && <p className="fx-calendar-empty">{empty ?? m.noMeetingsThisMonth}</p>}
    <table className="fx-month-view" data-week={week ? '' : undefined}><caption className="fx-sr-only">{m.monthCaption(label, dateLabel(`${month.slice(0, 7)}-01`, locale), timeZone)}</caption>
      <thead><tr>{cells.slice(0, 7).map(cell => <th key={cell.date} scope="col">{weekday(cell.date, locale)}</th>)}</tr></thead>
      <tbody>{Array.from({ length: cells.length / 7 }, (_, row) => <tr key={row}>{cells.slice(row * 7, row * 7 + 7).map(cell => <td key={cell.date} data-outside={!week && !cell.inMonth || undefined} data-weekend={[0, 6].includes(new Date(`${cell.date}T12:00:00Z`).getUTCDay()) || undefined} data-drop={over === cell.date || undefined}
        onDragOver={onMoveEvent ? event => { if (!carried || homeOf(carried) === cell.date) return; event.preventDefault(); setOver(cell.date); } : undefined}
        onDragLeave={onMoveEvent ? () => setOver(current => current === cell.date ? null : current) : undefined}
        onDrop={onMoveEvent ? () => { const moving = carried; setOver(null); setDragged(null); if (moving && homeOf(moving) !== cell.date) onMoveEvent(moving, cell.date); } : undefined}>
        <time className="fx-calendar-date" dateTime={cell.date} title={dateLabel(cell.date, locale)} aria-current={cell.date === currentDay ? 'date' : undefined}>{dayNumber(cell.date, locale)}</time>
        <div className="fx-month-view-events">{cell.visible.map(event => <EventButton key={event.id} event={event} selection={selection} month drag={dragFor(event)} />)}<MoreEvents events={cell.more} date={cell.date} selection={selection} /></div>
      </td>)}</tr>)}</tbody>
    </table>
    <AgendaList className="fx-month-view-agenda" label={label} groups={days.map(cell => ({ date: cell.date, items: cell.events }))} selection={selection} />{children}
  </div>;
}
export interface AgendaViewProps extends CalendarViewProps {
  /** First included ISO calendar date. */
  from: string;
  /** Last included ISO calendar date. */
  to: string
}
function AgendaList({ groups, selection, label, className }: { groups: ReadonlyArray<{ date: string; items: readonly CalendarEvent[] }>; selection: Selection; label: string; className?: string }) {
  return <ul className={cx('fx-calendar-agenda', className)} aria-label={label}>{groups.map(group => <ListGroup key={group.date} label={selection.m.agendaDay(weekday(group.date, selection.locale), dateLabel(group.date, selection.locale))} count={group.items.length}>
    {group.items.map(event => <li key={event.id}><EventButton event={event} selection={selection} agenda /></li>)}
  </ListGroup>)}</ul>;
}
/** The agenda range includes both ends. Empty dates are omitted. */
export function AgendaView(options: AgendaViewProps) {
  const { from, to, events, timeZone: _zone, now, selectedId, defaultSelectedId, onSelect, renderDetails, disabled, readOnly, loading, empty, label: givenLabel, legendExtra, className, children, ...props } = options;
  const selection = useSelection(options);
  const { timeZone, m } = selection;
  const label = givenLabel ?? m.meetingAgenda;
  const groups: Array<{ date: string; items: CalendarEvent[] }> = [];
  for (let date = from; date <= to;) {
    const lane = eventsOnDay(events, date, timeZone);
    const items = [...lane.allDay, ...lane.timed];
    if (items.length) groups.push({ date, items });
    const next = addDays(date, 1);
    if (next <= date) break;
    date = next;
  }
  return <div {...props} className={cx('fx-calendar-view', className)} aria-label={label} aria-busy={loading || undefined}>
    <Legend events={events} shown={unique(groups.flatMap(group => group.items))} m={m} extra={legendExtra} />
    {loading ? <p role="status" className="fx-calendar-empty">{m.loadingMeetings}</p> : !groups.length && <p className="fx-calendar-empty">{empty ?? m.noMeetingsInRange}</p>}
    <AgendaList groups={groups} selection={selection} label={label} />{children}
  </div>;
}
