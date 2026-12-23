import { Children, Fragment, cloneElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { cx } from './cx';
import { HOUSE_LOCALE } from './locale-defaults';
import { TIME_MESSAGES, type TimeMessages } from './messages/time';
import { clockTime, formatDateTime } from '../../shared/src/format/index';
import { LocalTime, type LocalTimeFormat } from './LocalTime';
// The server-safe module, not LocalTime's re-export: this file renders on the server, and LocalTime is a client module.
import { localTimeDate } from './local-time-date';
import { MachineLine } from './MachineLine';
import { NowRule } from './Now';
import { RowActions, type RowAction } from './RowActions';
import { Person } from './Avatar';
import type { PersonHue } from './person-hues';
import { eventTime, groupDays, groupPeriods, nowIndex, type EventTime } from './timeline-state';

/**
 * Static lists stay server-renderable. Times are absolute unless the caller asks for LocalTime's hydration-safe
 * relative display.
 */
export interface TimelineEventProps extends Omit<ComponentProps<'li'>, 'title'> {
  /** Compact audit layout with actor and verb on one line, object below and a zoned time tooltip. */
  variant?: 'default' | 'audit';
  /** Quietens an older audit event by one readable text tone; descending feeds infer this after three events. */
  older?: boolean;
  /** Event time as a Date, parseable date string or Unix timestamp in milliseconds; null for a step of a plan that has no date yet, drawn with `undated` in place of a time. */
  at: EventTime | null;
  /** The end of a span (a plan's period, a phase): the time reads from `at` to this. */
  until?: EventTime | null;
  /** What the time column says for an event with no date ("Not yet"); nothing when omitted. */
  undated?: ReactNode;
  /** The time column's words, already formatted by the product (a date in the instance's own format), drawn in place of the stamp so a row never shows one date in two formats. `at` still orders, groups and places the event against now. */
  when?: ReactNode;
  /** Optional event heading above its content. */
  title?: ReactNode;
  /** Decorative icon inside the event marker. */
  icon?: ReactNode;
  /** Event outcome tone; defaults to neutral. */
  tone?: 'neutral' | 'success' | 'danger';
  /** Person name or identity details, also used as the machine byline when machine is true. */
  by?: string | {
  /** Displayed person name or machine source name. */
  name: string;
  /** Stored identity hue used when rendering a person. */
  hue?: PersonHue;
  /** The person's stable id, joining a `PersonHueSurface` (see `Avatar`). */
  person?: string | null;
  /** The person's photo; a missing or failed image falls back to initials. */
  image?: string | null;
};
  /** Shows a machine provenance line instead of the person identity. */
  machine?: boolean;
  /** Hash or identifier displayed with a hash prefix and its first six characters. */
  code?: string;
  /** Marks an event as upcoming and can position the now rule in ascending timelines. */
  ahead?: boolean;
  /** Optional actions rendered in the event's shared action menu. */
  actions?: readonly RowAction[];
  /** Accessible name of the action menu; defaults to Event actions. */
  actionsLabel?: string;
  /** Collapses the body into native details; by default folds strings longer than 240 characters. */
  fold?: boolean;
  /** Disclosure summary text; defaults to Read details. */
  foldLabel?: string;
  /** Native details attributes applied when the event body is folded. */
  detailsProps?: ComponentProps<'details'>;
  /** LocalTime display format; defaults to time. */
  timeFormat?: LocalTimeFormat;
  /** IANA time zone for the timestamp, normally inherited from Timeline. */
  timeZone?: string;
  /** A recording offset may be shown alongside the exact event timestamp. */
  offset?: string;
  /** Makes the offset a button: on a call's timeline, pressing an event's place on the recording plays it from there. */
  onOffsetPress?: () => void;
  /** The offset button's accessible name ("Play from 1:32"); the offset itself when omitted. */
  offsetLabel?: string;
  /** Set by Timeline when it names the zone once: the event shows its time alone and keeps the zone in its tooltip. */
  zoneShown?: boolean;
  /** The time family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. Timeline passes its own to each event. */
  words?: Partial<TimeMessages>;
  /** The event is on its way out (its removal is being saved): it fades and slides aside, out of the pointer's way, until the list drops it. Quiet under reduced motion. */
  leaving?: boolean;
}
/** Whether an event in this format prints a clock, the only formats that need a zone named. */
const showsClock = (format: LocalTimeFormat | undefined) => format === undefined || format === 'time' || format === 'datetime';
/** The time alone, with the zone (named once by Timeline) and the full date in its tooltip. */
function ZonedTime({ at, format, zone, lang, unknown }: { at: EventTime; format: LocalTimeFormat; zone: string; lang?: string; unknown: string }) {
  const date = localTimeDate(at);
  if (!date) return <time className="fx-local-time">{unknown}</time>;
  const locale = lang || HOUSE_LOCALE;
  const exact = `${new Intl.DateTimeFormat(locale, { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date)} ${zone}`;
  return <time className="fx-local-time" dateTime={date.toISOString()} title={exact}>{format === 'datetime' ? formatDateTime(date, { timeZone: zone, locale }) : clockTime(date, { timeZone: zone, locale })}</time>;
}
/** Draws an event with time, provenance, optional outcome and expandable details. */
export function TimelineEvent({ variant, older, at, until, undated, when, title, icon, tone = 'neutral', by, machine, code, ahead, actions, actionsLabel, fold, foldLabel, detailsProps, timeFormat = 'time', timeZone, offset, onOffsetPress, offsetLabel, zoneShown, words, leaving, children, className, ...props }: TimelineEventProps) {
  const m = { ...TIME_MESSAGES, ...words };
  const folded = fold ?? (typeof children === 'string' && children.length > 240);
  const body = children == null ? null : folded ? <details {...detailsProps} className={cx("fx-timeline-details", detailsProps?.className)}><summary>{foldLabel ?? m.readDetails}</summary><div className="fx-timeline-body">{children}</div></details> : <div className="fx-timeline-body">{children}</div>;
  const audit = variant === 'audit';
  const date = audit && at != null ? new Date(typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(at) ? `${at}Z` : at) : null;
  const validDate = date != null && !Number.isNaN(date.getTime());
  const auditTime = audit && validDate ? new Intl.DateTimeFormat(props.lang || HOUSE_LOCALE, { timeZone: timeZone ?? 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date) : m.unknownTime;
  const person = typeof by === 'string' ? { name: by } : by;
  const stamp = (when: EventTime) => zoneShown && timeZone && showsClock(timeFormat) ? <ZonedTime at={when} format={timeFormat} zone={timeZone} lang={props.lang} unknown={m.unknownTime} /> : <LocalTime at={when} format={timeFormat} tz={timeZone} />;
  return <li {...props} className={cx('fx-timeline-event', className)} data-tone={tone} data-ahead={ahead || undefined} data-variant={audit ? 'audit' : undefined} data-older={audit && older || undefined} data-leaving={leaving || undefined} aria-busy={leaving || props['aria-busy'] || undefined}>
    <span className="fx-timeline-dot" aria-hidden="true">{icon}</span>
    <div className="fx-timeline-content">
      {(title != null || audit && person && !machine) && <div className="fx-timeline-title">{audit && person && !machine ? <><strong>{person.name}</strong>{' '}</> : null}{title}</div>}
      {machine ? <><MachineLine by={person?.name ?? m.machineGenerated} />{body}</> : <>{!audit && person && <Person name={person.name} hue={person.hue} person={person.person} image={person.image} size="xs" />}{body}</>}
    </div>
    <div className="fx-timeline-when">
      {!audit && offset && (onOffsetPress ? <button type="button" className="fx-timeline-code fx-timeline-seek" aria-label={offsetLabel} onClick={onOffsetPress}>{offset}</button> : <span className="fx-timeline-code">{offset}</span>)}
      {audit ? <time dateTime={validDate ? date.toISOString() : undefined} title={validDate ? `${date.toISOString()} (${timeZone ?? 'UTC'})` : m.unknownTime}>{auditTime}</time> : when != null ? <span className="fx-timeline-range">{when}</span> : at == null ? undated != null && <span className="fx-timeline-undated">{undated}</span> : until == null ? stamp(at) : <span className="fx-timeline-range">{stamp(at)} {m.rangeTo} {stamp(until)}</span>}
      {code && <code className="fx-timeline-code" title={code}>#{code.replace(/^#/, '').slice(0, 6)}</code>}
      {actions && <RowActions label={actionsLabel ?? m.eventActions} actions={actions} size="xs" />}
    </div>
  </li>;
}
export interface TimelineProps extends ComponentProps<'div'> {
  /** Compact audit records with second-precision times and quieter older events; defaults to default. */
  variant?: 'default' | 'audit';
  /** Optional current-time boundary inserted among the supplied events. */
  now?: {
  /** Boundary time as a Date, parseable date string or Unix timestamp in milliseconds. */
  at: EventTime;
  /** Label displayed on the current-time rule. */
  label: ReactNode;
  /** Optional content beside the current-time rule label. */
  detail?: ReactNode;
};
  /** The day the headings read against, so today's and yesterday's say so (and an older one names its weekday),
   *  without drawing the now rule; `now` does both. Pass the reader's clock once hydrated. */
  today?: EventTime;
  /** Names the zone once: true (the default) on a line above the events; "heading" at the end of the first day's
   *  heading, so a grouped timeline carries no line of its own (a line still, with no headings); false where the page
   *  already says it, such as in its section head with `LocalZone`. */
  zone?: boolean | 'heading';
  /** Adds a heading per day, per week (Monday first) or per month; a plan that spans months reads best by week or month. Defaults to none. */
  groupBy?: 'day' | 'week' | 'month' | 'none';
  /** IANA time zone for day headings and inherited timestamps; defaults to UTC. */
  timeZone?: string;
  /** Default LocalTime format for child events; defaults to time. */
  timeFormat?: LocalTimeFormat;
  /** Chronological direction of the supplied events; defaults to ascending and does not sort them. */
  order?: 'ascending' | 'descending';
  /** Filter controls displayed above the event list. */
  filters?: ReactNode;
  /** Content shown when there are no TimelineEvent children; defaults to No events yet. */
  empty?: ReactNode;
  /** The time family's words for the zone line, day headings and every event, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. Day headings are written in the lang attribute's locale, else en-GB. */
  words?: Partial<TimeMessages>;
}
function eventsIn(children: ReactNode): ReactElement<TimelineEventProps>[] {
  return Children.toArray(children).flatMap(child => {
    if (!isValidElement(child)) return [];
    if (child.type === Fragment) return eventsIn((child.props as { children?: ReactNode }).children);
    return child.type === TimelineEvent ? [child as ReactElement<TimelineEventProps>] : [];
  });
}
/** Pass TimelineEvent children in chronological order, or order="descending"
 * for a newest-first audit feed. Filters are a slot above the list. A plan runs
 * ascending with `now`: what is past reads as done (or missed, by its tone), what
 * is to come is `ahead`, an undated step waits after the rule, and `groupBy`
 * week or month heads a plan that spans months. */
export function Timeline({ variant, now, today, zone = true, groupBy = 'none', timeZone = 'UTC', timeFormat = 'time', order = 'ascending', filters, empty, words, children, className, ...props }: TimelineProps) {
  const m = { ...TIME_MESSAGES, ...words };
  const events = eventsIn(children);
  const data = events.map(event => event.props);
  const explicitAhead = order === 'ascending' ? data.findIndex(event => event.ahead) : -1;
  const boundary = now ? explicitAhead < 0 ? nowIndex(data, now.at, order) : explicitAhead : -1;
  const groupWith = { now: now?.at ?? today, timeZone, locale: props.lang || HOUSE_LOCALE, words: m };
  const groups = groupBy === 'day' ? groupDays(data, groupWith) : groupBy === 'week' || groupBy === 'month' ? groupPeriods(data, groupBy, groupWith) : [];
  const headings = new Map(groups.map(group => [group.start, group]));
  const rule = (key: string) => <li key={key} className="fx-timeline-now"><NowRule label={now!.label}>{now!.detail}</NowRule></li>;
  // The default dialect names its zone once, above the events, rather than under every one.
  const zoneShown = variant !== 'audit' && events.some(event => (event.props.variant ?? variant) !== 'audit' && showsClock(event.props.timeFormat ?? timeFormat));
  return <div {...props} className={cx('fx-timeline-frame', className)}>
    {filters != null && <div className="fx-timeline-filters">{filters}</div>}
    {zoneShown && (zone === true || zone === 'heading' && !groups.length) && <p className="fx-timeline-zone">{m.timesIn(timeZone)}</p>}
    <ol className="fx-timeline">
      {events.flatMap((event, index) => {
        const group = headings.get(index);
        return [
          index === boundary ? rule('now') : null,
          group ? <li key={`day-${index}`} className="fx-timeline-day"><h3>{group.label}</h3>{zoneShown && zone === 'heading' && group === groups[0] && <span className="fx-timeline-day-zone">{m.timesIn(timeZone)}</span>}</li> : null,
          cloneElement(event, { key: event.key ?? index, variant: event.props.variant ?? variant, older: event.props.older ?? (variant === 'audit' && order === 'descending' ? index >= 3 : undefined), timeZone: event.props.timeZone ?? timeZone, timeFormat: event.props.timeFormat ?? timeFormat, zoneShown: zoneShown && (event.props.timeZone ?? timeZone) === timeZone, ahead: event.props.ahead ?? (now ? event.props.at == null || eventTime(event.props.at) > eventTime(now.at) : undefined), words: event.props.words ?? words }),
        ];
      })}
      {boundary === events.length && now && rule('now-end')}
    </ol>
    {!events.length && (empty === undefined || typeof empty === 'string' || typeof empty === 'number'
      ? <p className="fx-timeline-empty">{empty === undefined ? m.noEvents : empty}</p>
      // A node (an EmptyState's heading and paragraph) cannot sit in a paragraph.
      : <div className="fx-timeline-empty">{empty}</div>)}
  </div>;
}
