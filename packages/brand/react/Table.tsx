import { cloneElement, isValidElement, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { cx } from './cx';
import { EmptyState } from './feedback';
import { flatChildren } from './flat-children';
import { Skeleton } from './Skeleton';
import { OpenRow, TableScroller } from './Selection';
import { TABLE_MESSAGES, type TableMessages } from './messages/table';

/**
 * Only the scroller and clickable rows need a client. Use an actual link in the name cell: `href` extends its hit
 * area without a second keyboard stop. Direct THead/TBody/Tr children get stack labels at server render; for rows
 * wrapped in another component, supply Td `label` yourself.
 */
export interface TableProps extends ComponentProps<'table'> {
  /** The surrounding Card supplies the border and shadow. */
  embedded?: boolean;
  /** Table caption and, when a string, the scroll-region's accessible name. */
  caption: ReactNode;
  /** Displays the caption visually; otherwise it remains available to assistive technology. */
  captionVisible?: boolean;
  /** Table row spacing register; defaults to default. */
  density?: 'default' | 'compact';
  /** Native CSS table-layout mode; defaults to auto. A fixed table of six columns or more turns auto under 800px
   *  of table, so its first column is never squeezed to nothing. */
  layout?: 'auto' | 'fixed';
  /**
   * Below 640px of table: `true` stacks each row as a labelled record, deriving direct cell labels from the headings;
   * `"line"` keeps each row one 48px line (canon 7.5), the first cell (its tile and name) with the last cell at the
   * line's end (one meta or the row's action), and every other cell after it as a 13px second line under the name.
   */
  stack?: boolean | 'line';
  /** Reduces the table's minimum width to 22rem for narrow layouts. */
  narrow?: boolean;
  /** true or 1 pins the name; 2 pins a separate checkbox and name column. */
  wide?: boolean | 1 | 2;
  /** Content below the scrollable table, such as pagination. */
  footer?: ReactNode;
  /** Controls above the scrollable table, such as filtering or bulk actions. */
  toolbar?: ReactNode;
  /** Maximum scroll-region height, in pixels for numbers or any CSS length string. */
  maxHeight?: CSSProperties['maxHeight'];
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<TableMessages>;
}
function words(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (isValidElement<{ children?: ReactNode; 'aria-label'?: string }>(node)) return node.props['aria-label'] ?? words(node.props.children);
  return Array.isArray(node) ? node.map(words).join(' ') : '';
}
function labelledRows(children: ReactNode): ReactNode {
  const parts = flatChildren(children);
  const head = parts.find(child => isValidElement(child) && child.type === THead);
  const headings = isValidElement<{ children?: ReactNode }>(head) ? flatChildren(head.props.children).flatMap(row => isValidElement<{ children?: ReactNode }>(row) ? flatChildren(row.props.children).map(cell => words(cell)) : []) : [];
  return parts.map(part => {
    if (!isValidElement<{ children?: ReactNode }>(part) || part.type !== TBody) return part;
    return cloneElement(part, {}, flatChildren(part.props.children).map(row => {
      if (!isValidElement<{ children?: ReactNode }>(row) || row.type !== Tr) return row;
      let column = 0;
      return cloneElement(row, {}, flatChildren(row.props.children).map(cell => {
        if (!isValidElement<TdProps>(cell)) return cell;
        const label = headings[column];
        column += cell.props.colSpan ?? 1;
        return cell.type === Td ? cloneElement(cell, { label: cell.props.label ?? label }) : cell;
      }));
    }));
  });
}
/** A semantic table with scrolling, optional pinned columns and labelled narrow-screen rows. */
// `words` is also this file's text-of-a-node helper, so the prop is read as tableWords.
export function Table({ embedded = false, caption, captionVisible, density = 'default', layout = 'auto', stack, narrow, wide, footer, toolbar, maxHeight, words: tableWords, className, children, style, ...props }: TableProps) {
  return <div className="fx-table-frame" data-embedded={embedded || undefined}><div className="fx-table-wrap fx-table-kit-wrap">
    {toolbar}
    <TableScroller wide={wide === true ? 1 : wide || 0} maxHeight={maxHeight} label={typeof caption === 'string' ? caption : tableWords?.table ?? TABLE_MESSAGES.table}>
      <table role="table" {...props} className={cx('fx-table', 'fx-table-kit', className)} data-row-size={density} data-stack={stack || undefined} data-narrow={narrow || undefined} data-wide={wide === true ? 1 : wide || undefined} data-layout={layout === 'fixed' ? 'fixed' : undefined} style={layout === 'fixed' ? style : { tableLayout: layout, ...style }}>
        <caption className={captionVisible ? 'fx-table-caption' : 'fx-table-caption-hidden'}>{caption}</caption>
        {stack === true ? labelledRows(children) : children}
      </table>
    </TableScroller>
    {footer != null && <div className="fx-table-footer">{footer}</div>}
  </div></div>;
}
/** Renders a native table header group with rowgroup semantics. */
export function THead(props: ComponentProps<'thead'>) { return <thead role="rowgroup" {...props} />; }
/** Renders a native table body group with rowgroup semantics. */
export function TBody(props: ComponentProps<'tbody'>) { return <tbody role="rowgroup" {...props} />; }
export interface TrProps extends ComponentProps<'tr'> {
  /** Marks the currently open row with the suite selection marker and aria-current. */
  current?: boolean;
  /** Marks the row as included in a bulk selection. */
  picked?: boolean;
  /** Destination used when a non-interactive part of the row is clicked. */
  href?: string;
  /** Handles row opening instead of following href on an ordinary click. */
  onOpen?: ComponentProps<'tr'>['onClick'];
}
/** A semantic table row with optional current, picked and row-opening states. */
export function Tr({ current, picked, href, onOpen, className, ...props }: TrProps) {
  const shared = { role: "row", ...props, className: cx(current && 'fx-current', className), 'data-picked': picked || undefined, 'aria-current': current ? 'true' as const : undefined };
  return href || onOpen ? <OpenRow {...shared} href={href} onOpen={onOpen} /> : <tr {...shared} />;
}
type Align = 'left' | 'center' | 'right' | 'start' | 'end';
export interface ThProps extends Omit<ComponentProps<'th'>, 'align' | 'width'> {
  /** Cell text alignment; numeric cells default to the end (right in a left-to-right page) when omitted. */
  align?: Align;
  /** Uses tabular figures and defaults alignment to the end, which is right in a left-to-right page. */
  numeric?: boolean;
  /** Column width in pixels or a CSS length, applied through inline style. */
  width?: CSSProperties['width'];
}
/** Renders a table heading with column scope by default and optional numeric alignment. */
export function Th({ align, numeric, width, className, style, scope = 'col', ...props }: ThProps) {
  return <th role={scope === "row" ? "rowheader" : "columnheader"} {...props} scope={scope} className={cx(numeric && 'fx-num', className)} style={{ textAlign: align ?? (numeric ? 'end' : undefined), width, ...style }} />;
}
export interface TdProps extends Omit<ComponentProps<'td'>, 'align'> {
  /** Cell text alignment; numeric cells default to the end (right in a left-to-right page) when omitted. */
  align?: Align;
  /** Uses tabular figures and defaults alignment to the end, which is right in a left-to-right page. */
  numeric?: boolean;
  /** Column label displayed beside the value when table rows stack (an empty cell draws no row there: a label with
   *  nothing beside it is never shown); with stack="line", before the value on the second line, for a value that
   *  needs its column's name (two dates side by side). */
  label?: string;
  /** With stack="line": this cell, not the last, sits at the end of the row's line on a phone. */
  end?: boolean;
  /** Clamps prose to this many lines, for a cell holding a sentence rather
   *  than a value: a withheld reason, a note. A row stays one line by default
   *  (canon 7.5) and a long cell ends in an ellipsis past its column; `clamp`
   *  is for the case where two lines read better than a truncated one, and the
   *  row grows to fit. Pass the full text in `title` so nothing is lost. */
  clamp?: 2 | 3;
}
/** Renders a table data cell with optional numeric alignment and stacked-layout label; a stacked row leaves out an empty cell, label and all. */
export function Td({ align, numeric, label, end, clamp, className, style, ...props }: TdProps) {
  return <td role="cell" {...props} data-label={label} data-end={end || undefined} data-clamp={clamp} className={cx(numeric && 'fx-num', clamp && 'fx-cell-clamp', className)} style={{ textAlign: align ?? (numeric ? 'end' : undefined), ...style }} />;
}
export interface IdentCellProps extends Omit<ComponentProps<'div'>, 'title'> {
  /** Leading identity tile, avatar or icon beneath an optional selection checkbox. */
  lead?: ReactNode;
  /** Primary record name, with full text exposed through a title attribute. */
  title: ReactNode;
  /** Full accessible text when title is a custom component. */
  titleText?: string;
  /** Secondary record detail below the name. */
  sub?: ReactNode;
  /** Uses monospace for the secondary detail; defaults to false. */
  mono?: boolean;
  /** Status or metadata content alongside the secondary detail. */
  flags?: ReactNode;
  /** A mark that belongs beside the name itself rather than under it: "You",
   *  a lock, a state chip. `flags` sits on the sub line, where a reader takes
   *  it as metadata about the record; this sits on the name line, where it
   *  reads as part of who the record is. Without it the only way to put a mark
   *  there was to build `title` as a fragment and repeat the plain text in
   *  `titleText`, which is easy to get subtly wrong. */
  mark?: ReactNode;
  /** Selection checkbox overlaid on the leading identity tile. */
  pick?: ReactNode;
}
/** Lays out a record's leading identity, name, secondary detail and optional flags. */
export function IdentCell({ lead, title, titleText, sub, mono = false, flags, mark, pick, className, ...props }: IdentCellProps) {
  return <div {...props} className={cx('fx-ident', className)}>
    {(lead != null || pick != null) && <span className="fx-ident-lead">{lead}{pick}</span>}
    <div className="fx-ident-copy"><div className="fx-ident-title" title={titleText ?? words(title)}>{mark != null && !isValidElement(title) ? <span>{title}</span> : title}{mark != null && <span className="fx-ident-mark">{mark}</span>}</div>
      {(sub != null || flags != null) && <div className="fx-ident-meta">{sub != null && <span className="fx-ident-sub" data-mono={mono || undefined}>{sub}</span>}{flags != null && <span className="fx-ident-flags">{flags}</span>}</div>}
    </div>
  </div>;
}
/** Place inside TBody; the table's busy state and this status announce once. */
export function TableSkeleton({ rows = 5, columns = 4, words: tableWords, label = tableWords?.loadingRows ?? TABLE_MESSAGES.loadingRows }: {
  /** Number of placeholder rows, with a minimum of 1; defaults to 5. */
  rows?: number;
  /** Number of placeholder columns, with a minimum of 1; defaults to 4. */
  columns?: number;
  /** Loading status announced in the first cell; defaults to Loading rows. */
  label?: string;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<TableMessages>;
}) {
  return <>{Array.from({ length: Math.max(1, rows) }, (_, r) => <Tr key={r}>
    {Array.from({ length: Math.max(1, columns) }, (_, c) => <Td key={c}>
      {r === 0 && c === 0 && <span role="status" className="fx-table-caption-hidden">{label}</span>}
      <Skeleton width={`${[68, 44, 82, 56][(r + c) % 4]}%`} height={14} />
    </Td>)}
  </Tr>)}</>;
}
/** Places an EmptyState in one table row spanning the supplied column count. */
export function TableEmpty({ columns, ...props }: ComponentProps<typeof EmptyState> & {
  /** Number of table columns spanned by the empty-state cell. */
  columns: number;
}) {
  return <Tr><Td colSpan={columns}><EmptyState {...props} /></Td></Tr>;
}
