import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { ActivityTimeline } from './ActivityTimeline';
import { Person } from './Avatar';
import { EmptyState } from './feedback';
import { cx } from './cx';
import { Icon } from './icons';
import { LocalTime, type LocalTimeFormat } from './LocalTime';
import type { PersonHue } from './person-hues';
import { Loading, SkeletonRows } from './Skeleton';
import { Table, TableEmpty, TableSkeleton, TBody, Td, Th, THead, Tr, type TableProps } from './Table';
import { TABLE_MESSAGES } from './messages/table';
import type { TimeMessages } from './messages/time';
import { ToolbarBand } from './ToolbarBand';
import { ViewFrame, ViewPane, ViewSwitch, type ListView } from './ViewSwitch';

/** Who acted: a signed-in person, an agent, or the product itself (a sweep, a webhook, an API key). */
export interface ActivityLogActor {
  /** The name drawn beside the face: a person's name, an agent's, or the product's own for the machine. */
  name: string;
  /** A person draws their face; an agent and the machine draw a mark in its place. Defaults to person. */
  kind?: 'person' | 'agent' | 'machine';
  /** The person's resolved hue (see `Avatar`). */
  hue?: PersonHue;
  /** The person's stable id, joining a `PersonHueSurface` (see `Avatar`). */
  person?: string | null;
  /** Photo URL; a missing or failed image falls back to initials. */
  image?: string | null;
  /** A second line under the name in the table (a person's email). */
  detail?: string;
}

/** One row of an activity log: who did what, to which record, and when. */
export interface ActivityLogEntry {
  /** The row's own id, unique in the log. */
  id: string;
  /** When it happened, as a Date, a parseable date string or epoch milliseconds. */
  at: Date | string | number;
  /** Who did it; omitted where nobody is known (an anonymous viewer), which draws no one rather than a stand-in. */
  who?: ActivityLogActor;
  /** What happened, in the product's own words ("Changed the stage"). */
  what: ReactNode;
  /** The record it touched, on a muted line under what happened; a link where the record has a page. */
  detail?: ReactNode;
  /** Anything more (a change's fields, a request's metadata), folded under Details in the timeline view. */
  details?: ReactNode;
  /** The cells of the product's own extra columns, in the order of `columns`. */
  cells?: readonly ReactNode[];
}

/** A product's own column after What, Who and When (a change's diff, an IP address). */
export interface ActivityLogColumn {
  /** Column heading. */
  label: string;
  /** Preferred column width. */
  width?: CSSProperties['width'];
  /**
   * true (the default) puts the cell in the entry's Details fold, "line" beside what happened, and false keeps it to
   * the table.
   */
  inTimeline?: boolean | 'line';
}

/** The words every log has: the table's three headings, the timeline's fold and the switch between them. */
export interface ActivityLogHeadings {
  what: string;
  who: string;
  when: string;
  /** The timeline's fold for an entry's details and the product's own columns. */
  details: string;
  /** The view switch's accessible name. */
  view: string;
  table: string;
  timeline: string;
}

const HEADINGS: ActivityLogHeadings = { what: 'What happened', who: 'Who', when: 'When', details: 'Details', view: 'View', table: 'Table', timeline: 'Timeline' };

export interface ActivityLogProps extends Omit<TableProps, 'children' | 'caption' | 'toolbar' | 'footer'> {
  /** The log's accessible name, normally the page's ("Activity log"). */
  caption: string;
  /** How the entries are drawn: a timeline, newest first with a heading a day (the default), or the table. With
   *  `switchKey`, the view drawn until the person picks one. */
  view?: ListView;
  /** Offers both views behind a Table / Timeline switch in the toolbar, each person's choice remembered in their
   *  browser under this key, one a list ("admin.audit.view"). Omitted, the log draws `view` and no switch. */
  switchKey?: string;
  /** The page of entries to draw, newest first. */
  entries: readonly ActivityLogEntry[];
  /** The log's filters above the rows: a `FilterMenu` in a GET form, on a `ToolbarBand`. With `switchKey` the log
   *  draws the band itself, the switch at its end, so pass the band's contents rather than a band of their own. */
  filters?: ReactNode;
  /** Under the rows: the shared `Pagination`, or a client list's own Newer and Older. */
  pagination?: ReactNode;
  /** Draws skeleton rows in place of the entries while the first page loads. */
  loading?: boolean;
  /** What an empty page says; defaults to "Nothing recorded yet". */
  empty?: ComponentProps<typeof EmptyState>;
  /** The product's own columns after When; each entry's `cells` fill them. */
  columns?: readonly ActivityLogColumn[];
  /** Shows the Who column; false leaves it out, for a log that is one person's own. Defaults to true. */
  showWho?: boolean;
  /** The headings in the product's language; anything not named stays English. */
  headings?: Partial<ActivityLogHeadings>;
  /** How each time is drawn in the table (see `LocalTime`); defaults to datetime. The timeline draws a clock under
   *  each day's heading. */
  timeFormat?: LocalTimeFormat;
  /** IANA zone the times are drawn in; omitted, the reader's own after hydration. */
  timeZone?: string;
  /** The time family's words for the timeline, for a render on the server. */
  timeWords?: Partial<TimeMessages>;
  /** Name the zone (after each time in the table, once above the timeline); false when the page says it once
   *  (`LocalZone`). Defaults to true. */
  zone?: boolean;
}

function Who({ who }: { who: ActivityLogActor }) {
  const mark = who.kind === 'agent' ? <Icon name="bot" /> : who.kind === 'machine' ? <Icon name="server" /> : undefined;
  return <Person name={who.name} hue={who.hue} person={who.person} image={who.image} detail={who.detail} mark={mark} size="xs" />;
}

/**
 * A product's activity log: who did what, to which record, and when, newest first, with the product's filters above
 * and its pager under. Drawn as a timeline by default (a heading a day, whoever acted under what they did, the record
 * on a muted line, anything more in a Details fold, in the reader's time zone), or as the table, one row an entry,
 * which stacks into one record a row on a phone; `switchKey` offers both behind a Table / Timeline switch.
 * Server-renderable; the product keeps its own query and its own words for each action, and passes them in as entries.
 */
export function ActivityLog({ caption, view = 'timeline', switchKey, entries, filters, pagination, loading = false, empty, columns = [], showWho = true, headings, timeFormat = 'datetime', timeZone, timeWords, zone = true, stack = true, ...props }: ActivityLogProps) {
  const h = { ...HEADINGS, ...headings };
  const span = 2 + (showWho ? 1 : 0) + columns.length;
  const busy = loading || props['aria-busy'] || undefined;
  const emptyProps = empty ?? { title: 'Nothing recorded yet' };
  const toolbar = switchKey ? <ToolbarBand label={caption} className="fx-activity-band">{filters}<ViewSwitch words={h} /></ToolbarBand> : filters;
  const table = <Table {...props} caption={caption} stack={stack} toolbar={toolbar} footer={pagination} aria-busy={busy}>
    <THead>
      <Tr>
        <Th>{h.what}</Th>
        {showWho && <Th>{h.who}</Th>}
        <Th>{h.when}</Th>
        {columns.map(column => <Th key={column.label} width={column.width}>{column.label}</Th>)}
      </Tr>
    </THead>
    <TBody>
      {loading ? <TableSkeleton rows={4} columns={span} words={props.words} />
        : entries.length === 0 ? <TableEmpty columns={span} bare {...emptyProps} />
        : entries.map(entry => <Tr key={entry.id}>
          <Td className="fx-cell-primary"><span className="fx-cell-title">{entry.what}</span>{entry.detail != null && <span className="fx-cell-sub">{entry.detail}</span>}</Td>
          {showWho && <Td>{entry.who && <Who who={entry.who} />}</Td>}
          <Td><LocalTime at={entry.at} format={timeFormat} tz={timeZone} zone={zone} /></Td>
          {columns.map((column, index) => <Td key={column.label}>{entry.cells?.[index]}</Td>)}
        </Tr>)}
    </TBody>
  </Table>;
  const timeline = <section id={props.id} className={cx('fx-activity-timeline', props.className)} data-embedded={props.embedded || undefined} aria-label={caption} aria-busy={busy}>
    <ActivityTimeline entries={entries} columns={columns} showWho={showWho} timeZone={timeZone} zone={zone} detailsLabel={h.details} filters={toolbar} words={timeWords}
      empty={<EmptyState bare {...emptyProps} />}
      loading={loading ? <Loading label={props.words?.loadingRows ?? TABLE_MESSAGES.loadingRows}><SkeletonRows rows={4} /></Loading> : undefined} />
    {pagination != null && <div className="fx-activity-footer">{pagination}</div>}
  </section>;
  if (!switchKey) return view === 'table' ? table : timeline;
  return <ViewFrame storageKey={switchKey} defaultView={view}>
    <ViewPane view="table">{table}</ViewPane>
    <ViewPane view="timeline">{timeline}</ViewPane>
  </ViewFrame>;
}
