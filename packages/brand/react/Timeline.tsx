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
import { eventTime, groupDays, nowIndex, type EventTime } from './timeline-state';

/** Time and records. Static lists stay server-renderable; native details own
 * disclosure and the shared menu owns item actions. Times are absolute unless
 * the caller requests LocalTime's hydration-safe relative display. */
export interface TimelineEventProps extends Omit<ComponentProps<'li'>, 'title'> {
  /** Compact audit layout with actor and verb on one line, object below and a zoned time tooltip. */
  variant?: 'default' | 'audit';
  /** Quietens an older audit event by one readable text tone; descending feeds infer this after three events. */
  older?: boolean;
  /** Event time as a Date, parseable date string or Unix timestamp in milliseconds. */
  at: EventTime;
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
export function TimelineEvent({ variant, older, at, title, icon, tone = 'neutral', by, machine, code, ahead, actions, actionsLabel, fold, foldLabel, detailsProps, timeFormat = 'time', timeZone, offset, onOffsetPress, offsetLabel, zoneShown, words, children, className, ...props }: TimelineEventProps) {
  const m = { ...TIME_MESSAGES, ...words };
  const folded = fold ?? (typeof children === 'string' && children.length > 240);
  const body = children == null ? null : folded ? <details {...detailsProps} className={cx("fx-timeline-details", detailsProps?.className)}><summary>{foldLabel ?? m.readDetails}</summary><div className="fx-timeline-body">{children}</div></details> : <div className="fx-timeline-body">{children}</div>;
  const audit = variant === 'audit';
  const date = audit ? new Date(typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(at) ? `${at}Z` : at) : null;
  const validDate = date != null && !Number.isNaN(date.getTime());
  const auditTime = audit && validDate ? new Intl.DateTimeFormat(props.lang || HOUSE_LOCALE, { timeZone: timeZone ?? 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date) : m.unknownTime;
  const person = typeof by === 'string' ? { name: by } : by;
  return <li {...props} className={cx('fx-timeline-event', className)} data-tone={tone} data-ahead={ahead || undefined} data-variant={audit ? 'audit' : undefined} data-older={audit && older || undefined}>
    <span className="fx-timeline-dot" aria-hidden="true">{icon}</span>
    <div className="fx-timeline-content">
      {(title != null || audit && person && !machine) && <div className="fx-timeline-title">{audit && person && !machine ? <><strong>{person.name}</strong>{' '}</> : null}{title}</div>}
      {machine ? <><MachineLine by={person?.name ?? m.machineGenerated} />{body}</> : <>{!audit && person && <Person name={person.name} hue={person.hue} size="xs" />}{body}</>}
    </div>
    <div className="fx-timeline-when">
      {!audit && offset && (onOffsetPress ? <button type="button" className="fx-timeline-code fx-timeline-seek" aria-label={offsetLabel} onClick={onOffsetPress}>{offset}</button> : <span className="fx-timeline-code">{offset}</span>)}
      {audit ? <time dateTime={validDate ? date.toISOString() : undefined} title={validDate ? `${date.toISOString()} (${timeZone ?? 'UTC'})` : m.unknownTime}>{auditTime}</time> : zoneShown && timeZone && showsClock(timeFormat) ? <ZonedTime at={at} format={timeFormat} zone={timeZone} lang={props.lang} unknown={m.unknownTime} /> : <LocalTime at={at} format={timeFormat} tz={timeZone} />}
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
  /** Adds day headings when set to day; defaults to none. */
  groupBy?: 'day' | 'none';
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
 * for a newest-first audit feed. Filters are a slot above the list. */
export function Timeline({ variant, now, groupBy = 'none', timeZone = 'UTC', timeFormat = 'time', order = 'ascending', filters, empty, words, children, className, ...props }: TimelineProps) {
  const m = { ...TIME_MESSAGES, ...words };
  const events = eventsIn(children);
  const data = events.map(event => event.props);
  const explicitAhead = order === 'ascending' ? data.findIndex(event => event.ahead) : -1;
  const boundary = now ? explicitAhead < 0 ? nowIndex(data, now.at, order) : explicitAhead : -1;
  const groups = groupBy === 'day' ? groupDays(data, { now: now?.at, timeZone, locale: props.lang || HOUSE_LOCALE, words: m }) : [];
  const headings = new Map(groups.map(group => [group.start, group]));
  const rule = (key: string) => <li key={key} className="fx-timeline-now"><NowRule label={now!.label}>{now!.detail}</NowRule></li>;
  // The default dialect names its zone once, above the events, rather than under every one (A4 issue 8).
  const zoneShown = variant !== 'audit' && events.some(event => (event.props.variant ?? variant) !== 'audit' && showsClock(event.props.timeFormat ?? timeFormat));
  return <div {...props} className={cx('fx-timeline-frame', className)}>
    {filters != null && <div className="fx-timeline-filters">{filters}</div>}
    {zoneShown && <p className="fx-timeline-zone">{m.timesIn(timeZone)}</p>}
    <ol className="fx-timeline">
      {events.flatMap((event, index) => {
        const group = headings.get(index);
        return [
          index === boundary ? rule('now') : null,
          group ? <li key={`day-${index}`} className="fx-timeline-day"><h3>{group.label}</h3></li> : null,
          cloneElement(event, { key: event.key ?? index, variant: event.props.variant ?? variant, older: event.props.older ?? (variant === 'audit' && order === 'descending' ? index >= 3 : undefined), timeZone: event.props.timeZone ?? timeZone, timeFormat: event.props.timeFormat ?? timeFormat, zoneShown: zoneShown && (event.props.timeZone ?? timeZone) === timeZone, ahead: event.props.ahead ?? (now ? eventTime(event.props.at) > eventTime(now.at) : undefined), words: event.props.words ?? words }),
        ];
      })}
      {boundary === events.length && now && rule('now-end')}
    </ol>
    {!events.length && <p className="fx-timeline-empty">{empty === undefined ? m.noEvents : empty}</p>}
  </div>;
}
