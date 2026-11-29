"use client";

import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { cx } from './cx';
import { slot } from './slot';
import { Icon } from './icons';
import { Count } from './Notice';
import { Tabs } from './Tabs';
import { tabIds } from './tabs-state';
import { Menu, MenuContent, MenuItem, MenuTrigger, MenuSeparator } from './Popover';
import { isTypingTarget } from './keys';
import { reorderKey } from './sortable-state';
import { boardAnnouncement, boardKeyMove, boardSegments, boardStay, columnSummary, moveCard, type BoardGroup, type BoardLane, type BoardMove, type BoardRecord } from './board-state';
import { readingDirection, useLocale } from './locale';
export type { BoardGroup, BoardMove, BoardRecord } from './board-state';

/** A data-owned board. columns/onMove is controlled; defaultColumns keeps moves
 * here. onMove receives the next columns and the final insertion position.
 * Stable, board-wide card IDs preserve focus after moves across columns.
 * Limits are advisory. Rendering a card never grants permission to move it.
 */
export interface BoardColumnData<T extends BoardRecord = BoardRecord> extends BoardLane<T> {
  /** Stage colour index from 1 to 5; omitted for a neutral stage. */
  stage?: 1 | 2 | 3 | 4 | 5;
  /** Formatted total displayed below the heading. */
  total?: ReactNode;
  /** Stage progress as a fraction from zero to one. */
  progress?: number;
  /** Initial collapsed state; defaults to false. */
  defaultCollapsed?: boolean;
  /** Draws the head quietly, a dashed edge on no ground with its total as meta, for leads not yet in the pipeline; defaults to false. */
  ghost?: boolean;
  /** Replaces the heading's text with a node (a status chip, a menu on the stage's name); `title` stays its name for the hover and the accessible name. */
  heading?: ReactNode;
  /** Content after the cards: a "Show more" for a column that holds more than it loaded. */
  footer?: ReactNode;
}
export interface BoardProps<T extends BoardRecord = BoardRecord> extends Omit<ComponentProps<'div'>, 'children'> {
  /** Accessible name for the board and its narrow column tabs. */
  label: string;
  /** Controlled columns; supply onMove to persist changes. */
  columns?: readonly BoardColumnData<T>[];
  /** Initial columns for local moves; defaults to an empty board. */
  defaultColumns?: readonly BoardColumnData<T>[];
  /** Receives the next columns and final insertion position after a move. */
  onMove?: (columns: readonly BoardColumnData<T>[], move: BoardMove) => void;
  /** Renders each record; defaults to a BoardCard with its title. */
  renderCard?: (card: T) => ReactNode;
  /** Formats the sum of record values when a column has no explicit total. A column loaded in part (`count`) gets
   * none: the sum of the records it holds is not its total, so pass that column's `total`. */
  formatTotal?: (total: number) => ReactNode;
  /** Disables interaction; defaults to false. */
  disabled?: boolean;
  /** Hides move controls and prevents moves; defaults to false. */
  readOnly?: boolean;
  /** Shows loading copy and prevents moves; defaults to false. */
  loading?: boolean;
  /** Content shown when there are no columns or records. */
  empty?: ReactNode;
  /** Captions over consecutive columns, such as leads before opportunities; a narrow board's tabs name columns instead. */
  groups?: readonly BoardGroup[];
  /** Whether a card can be put in a new place within its own column (the Move menu's up, down, top and bottom, and Alt+Up/Down); defaults to true. Off for a board whose columns are sorted by the data, where a drop only changes the column. */
  reorder?: boolean;
}
const useFrameEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
/** A pipeline with draggable cards, keyboard moves and an accessible Move menu. */
export function Board<T extends BoardRecord>({ label, columns: controlled, defaultColumns = [], onMove, renderCard, formatTotal, disabled, readOnly, loading, empty, groups, reorder = true, className, ref, onKeyDown, ...props }: BoardProps<T>) {
  const m = useLocale().messages.board;
  const [own, setOwn] = useState(defaultColumns);
  const columns = controlled ?? own;
  const frame = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState(columns[0]?.id ?? '');
  const current = columns.some(c => c.id === active) ? active : columns[0]?.id ?? '';
  const [said, setSaid] = useState({ text: '', serial: 0 });
  // A keyboard move that cannot happen (the card is at the edge, or the way is locked) says
  // why in the same live region, rather than doing nothing in silence. It listens on the
  // frame, before the move handler, and leaves every move that will happen to it.
  useEffect(() => {
    const node = frame.current;
    if (!node || disabled || readOnly || loading) return;
    const stayed = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-board-card]');
      if (!row || row.closest('.fx-board-frame') !== node) return;
      const stay = boardStay(columns, row.dataset.boardCard!, event, readingDirection(row), m);
      if (!stay) return;
      event.preventDefault();
      setSaid(previous => ({ text: stay, serial: previous.serial + 1 }));
    };
    node.addEventListener('keydown', stayed);
    return () => node.removeEventListener('keydown', stayed);
  }, [columns, disabled, readOnly, loading, m]);
  const [drag, setDrag] = useState<{ cardId: string; height: number; initial: typeof columns } | null>(null);
  const [drop, setDrop] = useState<BoardMove | null>(null);
  // The card that last changed column, and the column it went to: it lands there once.
  const [landed, setLanded] = useState<{ cardId: string; columnId: string } | null>(null);
  const pendingFocus = useRef<{ id: string; order: string; announcement: string } | null>(null);
  const tabsId = useId(), hint = useId(), captionId = useId();
  const locked = disabled || readOnly || loading;
  const keyFor = (lanes: readonly BoardColumnData<T>[]) => JSON.stringify(lanes.map(c => [c.id, c.items.map(i => i.id)]));
  const orderKey = keyFor(columns);
  useFrameEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => setNarrow(node.getBoundingClientRect().width < 640);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);
  useFrameEffect(() => {
    if (!pendingFocus.current || pendingFocus.current.order !== orderKey) return;
    const target = [...(frame.current?.querySelectorAll<HTMLElement>('[data-board-card]') ?? [])].find(node => node.dataset.boardCard === pendingFocus.current?.id);
    target?.querySelector<HTMLButtonElement>('[data-board-move]')?.focus();
    const text = pendingFocus.current.announcement;
    pendingFocus.current = null;
    setSaid(previous => ({ text, serial: previous.serial + 1 }));
  }, [orderKey]);
  const reveal = (id: string) => {
    setActive(id);
    const root = scroller.current;
    const target = [...(root?.querySelectorAll<HTMLElement>('[data-board-column]') ?? [])].find(node => node.dataset.boardColumn === id);
    if (root && target) root.scrollLeft += target.getBoundingClientRect().left - root.getBoundingClientRect().left - 4;
  };
  const settle = (move: BoardMove) => {
    if (locked) return;
    // A board that does not reorder has nothing to do with a drop in the column the card already sits in.
    if (!reorder && columns.some(c => c.id === move.columnId && c.items.some(i => i.id === move.cardId))) return;
    const next = moveCard(columns, move);
    if (next === columns) return;
    if (controlled === undefined) setOwn(next);
    pendingFocus.current = { id: move.cardId, order: keyFor(next), announcement: boardAnnouncement(next, move.cardId, m) };
    setCollapsed(previous => ({ ...previous, [move.columnId]: false }));
    reveal(move.columnId);
    setLanded(columns.some(c => c.id === move.columnId && c.items.some(i => i.id === move.cardId)) ? null : { cardId: move.cardId, columnId: move.columnId });
    onMove?.(next, move);
  };
  const board = <div ref={scroller} className="fx-board" role="region" aria-label={label} tabIndex={0}
    onScroll={() => {
      if (!narrow || !scroller.current) return;
      const left = scroller.current.getBoundingClientRect().left;
      const closest = [...scroller.current.children].reduce<HTMLElement | null>((best, node) => !best || Math.abs(node.getBoundingClientRect().left - left) < Math.abs(best.getBoundingClientRect().left - left) ? node as HTMLElement : best, null);
      if (closest?.dataset.boardColumn) setActive(closest.dataset.boardColumn);
    }}>
    {(!narrow && groups?.length ? boardSegments(columns, groups) : [{ group: -1, label: undefined, columns: [...columns] }]).map((segment, at, segments) => {
      const lanes = segment.columns.map(column => lane(column));
      if (segments.length === 1 && segment.label === undefined) return lanes;
      const open = segment.columns.filter(column => !(collapsed[column.id] ?? column.defaultCollapsed ?? false)).length;
      return <div key={`${at}-${segment.group}`} className="fx-board-group" role={segment.label ? 'group' : undefined} aria-labelledby={segment.label ? `${captionId}-${at}` : undefined}
        style={{ '--fx-board-open': open, '--fx-board-closed': segment.columns.length - open } as CSSProperties}>
        <p className="fx-board-group-caption" id={segment.label ? `${captionId}-${at}` : undefined} aria-hidden={segment.label ? undefined : true}>{segment.label}</p>
        <div className="fx-board-group-columns">{lanes}</div>
      </div>;
    })}
    {!columns.length && <p className="fx-board-empty">{loading ? m.loadingColumns : empty ?? m.noColumns}</p>}
  </div>;
  function lane(column: BoardColumnData<T>) {
    const summary = columnSummary(column);
    const takesDrop = !!drag && !locked && !column.disabled && !(column.noDrop && !column.items.some(i => i.id === drag.cardId)) && !(!reorder && column.items.some(i => i.id === drag.cardId));
    const ids = tabIds(tabsId, column.id);
    const placeholder = (index: number) => drag && drop?.columnId === column.id && drop.index === index ? <li key="placeholder" data-board-insertion={index} aria-hidden="true" className="fx-board-placeholder" style={{ height: drag.height }} /> : null;
    return <BoardColumn key={column.id} data-board-column={column.id} id={narrow ? ids.panel : undefined} role={narrow ? 'tabpanel' : undefined}
      aria-labelledby={narrow ? ids.tab : undefined} title={column.title} heading={column.heading} footer={column.footer} count={summary.count} limit={column.limit} stage={column.stage} ghost={column.ghost}
      total={column.total ?? (summary.count > column.items.length ? undefined : formatTotal?.(summary.total))} shown={column.items.length} progress={column.progress} collapsed={narrow ? false : collapsed[column.id] ?? column.defaultCollapsed ?? false} onCollapsedChange={value => setCollapsed(previous => ({ ...previous, [column.id]: value }))}
      empty={loading ? m.loadingRecords : m.noRecords}
      onDragOver={event => {
        if (!takesDrop) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'move';
        const insertion = (event.target as HTMLElement).closest<HTMLElement>('[data-board-insertion]');
        if (insertion) {
          setDrop({ cardId: drag.cardId, columnId: column.id, index: Number(insertion.dataset.boardInsertion) });
          return;
        }
        const row = (event.target as HTMLElement).closest<HTMLElement>('[data-board-card]');
        const remaining = column.items.filter(i => i.id !== drag.cardId);
        let index = remaining.length;
        if (row) {
          const at = remaining.findIndex(i => i.id === row.dataset.boardCard);
          if (at >= 0) index = at + (event.clientY > row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2 ? 1 : 0);
        }
        setDrop({ cardId: drag.cardId, columnId: column.id, index });
      }}
      onDrop={event => {
        if (!takesDrop) return;
        event.preventDefault();
        if (drag.initial === columns && drop) settle(drop);
        setDrag(null); setDrop(null);
      }}>
      {column.items.length > 0 || drag ? <ol className="fx-board-cards" aria-label={m.records(column.title)}>
        {column.items.map(card => {
          const index = column.items.filter(item => item.id !== drag?.cardId).findIndex(item => item.id === card.id);
          const actualIndex = column.items.findIndex(item => item.id === card.id);
          const canMove = !locked && !card.disabled && !column.disabled;
          return <li key={card.id} className="fx-board-slot">
            {index >= 0 && placeholder(index) && <div data-board-insertion={index} aria-hidden="true" className="fx-board-placeholder" style={{ height: drag!.height }} />}
            <div className="fx-board-record" data-board-card={card.id} data-dragging={drag?.cardId === card.id || undefined} draggable={canMove}
              data-landed={landed?.cardId === card.id && landed.columnId === column.id || undefined}
              onAnimationEnd={event => { if (event.target === event.currentTarget && landed?.cardId === card.id) setLanded(null); }}
              onDragStart={event => {
                if (!canMove || (event.target as HTMLElement).closest('.fx-board-actions, .fx-board-card-action')) { event.preventDefault(); return; }
                event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', card.id);
                event.dataTransfer.setDragImage(event.currentTarget, 20, 20);
                setDrag({ cardId: card.id, height: event.currentTarget.getBoundingClientRect().height, initial: columns });
              }} onDragEnd={() => { setDrag(null); setDrop(null); }}>
              {renderCard ? renderCard(card) : <BoardCard title={card.title} disabled={disabled || card.disabled} />}
              {!readOnly && <div className="fx-board-actions">
                <Menu><MenuTrigger data-board-move="" className="fx-board-action" disabled={!canMove} aria-label={m.move(card.title)} aria-describedby={hint}
                  onKeyDown={event => {
                    // MenuTrigger owns plain Up/Down. Claim modified nudges
                    // first, including a boundary nudge that changes nothing.
                    const key = { ...event, isComposing: event.nativeEvent.isComposing };
                    if (reorderKey(key) === null) return;
                    event.preventDefault();
                    const move = boardKeyMove(columns, card.id, key, readingDirection(event.currentTarget));
                    if (move) settle(move);
                  }}
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"><Icon name="more" /></MenuTrigger>
                  <MenuContent aria-label={m.move(card.title)}>
                    {reorder && <>
                      <MenuItem disabled={!canMove || actualIndex === 0} onSelect={() => settle({ cardId: card.id, columnId: column.id, index: actualIndex - 1 })}>{m.moveUp}</MenuItem>
                      <MenuItem disabled={!canMove || actualIndex === column.items.length - 1} onSelect={() => settle({ cardId: card.id, columnId: column.id, index: actualIndex + 1 })}>{m.moveDown}</MenuItem>
                      <MenuItem disabled={!canMove || actualIndex === 0} onSelect={() => settle({ cardId: card.id, columnId: column.id, index: 0 })}>{m.moveToTop}</MenuItem>
                      <MenuItem disabled={!canMove || actualIndex === column.items.length - 1} onSelect={() => settle({ cardId: card.id, columnId: column.id, index: column.items.length - 1 })}>{m.moveToBottom}</MenuItem>
                      <MenuSeparator />
                    </>}
                    {columns.filter(c => c.id !== column.id).map(c => <MenuItem key={c.id} disabled={!canMove || c.disabled || c.noDrop} onSelect={() => settle({ cardId: card.id, columnId: c.id, index: c.items.length })}>{c.title}</MenuItem>)}
                  </MenuContent>
                </Menu>
              </div>}
            </div>
          </li>;
        })}
        {placeholder(column.items.filter(card => card.id !== drag?.cardId).length)}
      </ol> : null}
    </BoardColumn>;
  }
  return <div {...props} ref={node => { frame.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} className={cx('fx-board-frame', className)} aria-busy={loading || undefined} data-narrow={narrow || undefined} aria-disabled={disabled || undefined}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || locked || isTypingTarget(event.target)) return;
      if (event.key === 'Escape' && drag) { setDrag(null); setDrop(null); return; }
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-board-card]');
      if (!row || row.closest('.fx-board-frame') !== frame.current) return;
      const move = boardKeyMove(columns, row.dataset.boardCard!, { ...event, isComposing: event.nativeEvent.isComposing }, readingDirection(row));
      if (move) { event.preventDefault(); settle(move); }
    }}>
    <p className="fx-sr-only" id={hint}>{m.moveHint}</p>
    {narrow ? <Tabs id={tabsId} label={m.columnTabs(label)} variant="pills" value={current} onValueChange={reveal} items={columns.map(c => ({ value: c.id, label: c.title, count: columnSummary(c).count }))}>{board}</Tabs> : board}
    <p className="fx-sr-only" role="status" aria-live="polite" aria-atomic="true"><span key={said.serial}>{said.text}</span></p>
  </div>;
}

export interface BoardColumnProps extends Omit<ComponentProps<'section'>, 'title'> {
  /** Visible record or column name, with the full text available on hover. */
  title: string;
  /** Number of records in the column. */
  count: number;
  /** How many of `count` the column holds when it is loaded in part; its foot then says how many are not shown,
   * for a screen reader as much as the eye, since the list it reads holds fewer than the head says. */
  shown?: number;
  /** Formatted total displayed below the heading. */
  total?: ReactNode;
  /** Advisory record limit; exceeding it changes the count without blocking moves. */
  limit?: number;
  /** Stage colour index from 1 to 5; omitted for a neutral stage. */
  stage?: 1 | 2 | 3 | 4 | 5;
  /** Stage progress as a fraction from zero to one. */
  progress?: number;
  /** Controlled collapsed state. */
  collapsed?: boolean;
  /** Initial collapsed state; defaults to false. */
  defaultCollapsed?: boolean;
  /** Called with the next collapsed state. */
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Content shown when there are no columns or records. */
  empty?: ReactNode;
  /** Draws the head quietly, a dashed edge on no ground with its total as meta, for leads not yet in the pipeline; defaults to false. */
  ghost?: boolean;
  /** Replaces the heading's text with a node; `title` stays its name. */
  heading?: ReactNode;
  /** Content after the records, such as a "Show more". */
  footer?: ReactNode;
}
/** A stage heading with totals, an advisory limit and a collapsible record list. */
export function BoardColumn({ title, count, shown, total, limit, stage, progress, collapsed, defaultCollapsed = false, onCollapsedChange, empty, ghost, heading, footer, className, children, ...props }: BoardColumnProps) {
  const m = useLocale().messages.board;
  const [own, setOwn] = useState(defaultCollapsed);
  const closed = collapsed ?? own;
  const toggle = () => { if (collapsed === undefined) setOwn(!closed); onCollapsedChange?.(!closed); };
  const contentId = useId();
  const hidden = shown === undefined ? 0 : Math.max(0, count - shown);
  return <section {...props} aria-label={props['aria-labelledby'] ? undefined : title} className={cx('fx-board-column', className)} data-collapsed={closed || undefined} data-stage={stage} data-ghost={ghost || undefined}>
    <header className="fx-board-column-head">
      <div className="fx-board-column-title">{stage && <span className="fx-board-stage" aria-hidden="true" />}<h3 title={title}>{heading ?? title}</h3>
        <Count value={count} className="fx-board-count" data-over-limit={limit !== undefined && count > limit || undefined} aria-label={limit !== undefined ? m.countOfLimitSaid(count, limit, count > limit) : undefined} />
        <button type="button" className="fx-board-action fx-board-collapse" aria-label={closed ? m.expand(title) : m.collapse(title)} aria-expanded={!closed} aria-controls={contentId} onClick={toggle}><Icon name={closed ? 'chevron-right' : 'chevron-left'} /></button>
      </div>
      {!closed && <>{(total != null || limit !== undefined) && <div className="fx-board-totals">{total != null && <strong>{total}</strong>}{limit !== undefined && <span>{m.countOfLimit(count, limit)}</span>}</div>}
        {progress !== undefined && <div className="fx-board-progress" role="meter" aria-label={m.progress(title)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.max(0, Math.min(1, progress)) * 100)}><span style={{ width: `${Math.max(0, Math.min(1, progress)) * 100}%` }} /></div>}</>}
    </header>
    <div id={contentId} hidden={closed}>{children ?? (hidden > 0 ? null : <p className="fx-board-empty">{empty ?? m.noRecords}</p>)}{hidden > 0 && <p className="fx-board-more">{m.notShown(hidden)}</p>}{footer}</div>
  </section>;
}

type CardSlots = {
  /** Visible record or column name, with the full text available on hover. */
  title: string;
  /** Leading identity tile, usually a LogoTile. */
  lead?: ReactNode;
  /** Supporting record description below the title. */
  meta?: ReactNode;
  /** Formatted amount on its own line, in the row register (14px 600). */
  value?: ReactNode;
  /** Trailing footer detail, such as time in stage. */
  endMeta?: ReactNode;
  /** Wrapping row of tags or status chips. */
  chips?: ReactNode;
  /** Footer identity, usually a Person. */
  face?: ReactNode;
  /**
   * One action of the card's own beside opening it, such as Qualify, drawn above the footer: usually an `xs`
   * Button. The card's title then becomes its open target, stretched over the card, so the action is a sibling of
   * it, never a control inside a control: Tab reaches each, neither names the other, and a click on the action
   * never opens the card. Name it for its card ("Qualify Koi Games"), since a board holds many.
   */
  action?: ReactNode;
  /** Draws the current record with the accent wash and edge; defaults to false. */
  selected?: boolean;
  /** Urgent keeps white paper with a softened ruby edge, a ruby value and its glyph (canon 6); defaults to plain. */
  tone?: 'plain' | 'urgent';
  /** Disables interaction; defaults to false. */
  disabled?: boolean;
  /** Applies the card to its single link child; defaults to false. */
  asChild?: boolean;
  /** Additional content, or the router link when asChild is true. */
  children?: ReactNode;
};
export type BoardCardProps = CardSlots & (
  Omit<ComponentProps<'button'>, 'title' | 'children' | 'value'> & {
    /** Omit to render a button. */
    href?: never
  } | Omit<ComponentProps<'a'>, 'title' | 'children' | 'value'> & {
    /** Destination for the record link. */
    href: string
  }
);
/** An urgent card's words, a component of its own so that BoardCard itself calls no hook. */
function UrgentWords() { return <>{`, ${useLocale().messages.board.urgent}`}</>; }
/** A record button or link with identity, amount and footer slots; move controls remain siblings. */
export function BoardCard({ title, lead, meta, value, chips, face, endMeta, action, selected, tone = 'plain', disabled, asChild, children, className, ...props }: BoardCardProps) {
  // Not colour alone (WCAG 1.4.1): the glyph is drawn, the tone's words are read.
  const glyph = tone === 'urgent' ? <Icon name="alert" size={14} /> : null;
  const words = tone === 'urgent' ? <span className="fx-sr-only"><UrgentWords /></span> : null;
  const name = <span className="fx-board-card-title" title={title}>{title}</span>;
  const body = (heading: ReactNode) => <><span className="fx-board-card-head">{lead != null && <span className="fx-board-card-lead">{lead}</span>}<span className="fx-board-card-ident">{heading}{meta != null && <span className="fx-board-card-meta">{meta}</span>}</span>{value == null && glyph && <span className="fx-board-card-tone">{glyph}{words}</span>}</span>{value != null && <span className="fx-board-card-value">{glyph}{value}{words}</span>}{chips != null && <span className="fx-board-card-chips">{chips}</span>}{action != null && <span className="fx-board-card-action">{action}</span>}{(face != null || endMeta != null) && <span className="fx-board-card-face">{face}{endMeta != null && <span className="fx-board-card-end">{endMeta}</span>}</span>}{!asChild && children}</>;
  const card = { className: cx('fx-board-card', className), 'data-selected': selected || undefined, 'data-tone': tone === 'urgent' ? tone : undefined };
  const current = selected ? 'true' as const : undefined;
  /** The card's one open target: its router link (asChild), a link or a button. */
  const target = (attrs: Record<string, unknown>, content: ReactNode) => {
    if (asChild && isValidElement<ComponentProps<'a'>>(children)) {
      const child = cloneElement(children, disabled ? { href: undefined, tabIndex: -1, 'aria-disabled': true, onClickCapture: event => { event.preventDefault(); event.stopPropagation(); } } : {}, content);
      return slot(child, attrs);
    }
    if (props.href !== undefined) {
      const stop = (event: { preventDefault: () => void; stopPropagation: () => void }) => { event.preventDefault(); event.stopPropagation(); };
      return <a {...attrs as ComponentProps<'a'>} href={disabled ? undefined : props.href} role={disabled ? 'link' : undefined}
        tabIndex={disabled ? -1 : props.tabIndex} onClick={disabled ? stop : props.onClick}
        onClickCapture={disabled ? stop : props.onClickCapture} onAuxClick={disabled ? stop : props.onAuxClick}>{content}</a>;
    }
    return <button type="button" {...attrs as ComponentProps<'button'>} disabled={disabled}>{content}</button>;
  };
  // A control inside the card's button would be invalid and unreachable, so a card with an action of its own is
  // paper, not a target: its title is the open target, stretched over the card (board.css), and the action a sibling.
  if (action != null) return <div {...card} data-action="" aria-disabled={disabled || undefined}>{body(target({ ...props, className: 'fx-board-card-open', 'aria-current': current }, name))}</div>;
  return target({ ...props, ...card, 'aria-current': current, 'aria-disabled': disabled || undefined }, body(name));
}
