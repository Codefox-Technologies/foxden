"use client";

import { Children, Fragment, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { isTypingTarget } from './keys';
import { menuTypeahead, rove } from './overlay';
import { settled, slot } from './slot';
import { useLocale } from './locale';
import { useVirtualRows, virtualChildren } from './use-virtual-rows';
import { rowPosition, shouldVirtualise, type VirtualSetting } from './virtual-rows';

/** Record rows, grouped or plain. `roving` opts a named set into arrow navigation;
 * links stay links, buttons stay buttons. Ordinary lists retain native tab order.
 * Lead and trail are outside the row action so either may contain a control. */
export interface ListProps extends ComponentProps<'ul'> {
  /** Row density and stripe treatment; defaults to plain. */
  variant?: 'plain' | 'dense' | 'striped';
  /** Accessible list name, required to enable roving keyboard navigation. */
  label?: string;
  /** Enables arrows and typeahead when label is supplied; defaults to false. */
  roving?: boolean;
  /** Type a row's first letters to jump to it. On by default wherever `roving`
   *  is, and turned off by a host that owns single printable keys itself.
   *
   *  The two were one switch until Culpeo's inbox tried to adopt the list: its
   *  vocabulary *is* single keys (j, k, e, r, n), and typeahead consumes every
   *  printable key and calls preventDefault on it, so turning on arrow roving
   *  silently killed the product's shortcuts. Arrows, Home and End are the part
   *  of the roving pattern a record list always wants; typeahead is the part a
   *  host may already have spent its keys on. */
  typeahead?: boolean;
  /** Draws only the rows near the viewport once there are more than 200 direct rows, or more than the number given. Each drawn ListItem states its position in the whole list; arrows, Home, End and typeahead still reach every row. A ListGroup counts as one row. Omitted draws every row. */
  virtual?: VirtualSetting;
}

/** A drawn row's place in a windowed list, read by ListItem for its own element. */
const RowPosition = createContext<ReturnType<typeof rowPosition> | null>(null);
const NO_ROWS: readonly number[] = [];
function rowsIn(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap(child => isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment ? rowsIn(child.props.children) : [child]);
}
/** A row that is not drawn has no element to query, so its props say whether arrows may land on it. */
function rowAction(child: ReactNode): { title: string; current: boolean } | null {
  if (!isValidElement(child) || child.type !== ListItem) return null;
  const props = child.props as Record<string, unknown>;
  if (props.disabled || props['aria-disabled'] === true || props['aria-disabled'] === 'true') return null;
  if (props.href === undefined && !props.onSelect && !props.asChild) return null;
  return { title: String(props.title ?? ''), current: !!props.current };
}
/** Record list with optional named roving keyboard navigation across its links and buttons. */
export function List({ variant = 'plain', label, roving = false, typeahead = true, virtual, className, children, ref, onKeyDown, onFocus, style, ...props }: ListProps) {
  const root = useRef<HTMLUListElement>(null);
  const search = useRef({ text: '', at: 0 });
  useImperativeHandle(ref, () => root.current!, []);
  const controls = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-list-action]:not(:disabled):not([aria-disabled="true"])') ?? [])]
    .filter(node => node.closest('[data-list-root]') === root.current);
  const enabled = roving && !!label;
  // Windowed, the rows are indices and the roving tab stop is one of them, kept drawn wherever the list scrolls.
  // Read once per new set of children, not on every scroll.
  const all = useMemo(() => virtual === undefined || virtual === false ? null : rowsIn(children), [children, virtual]);
  const windowed = !!all && shouldVirtualise(all.length, virtual);
  const actions = useMemo(() => windowed ? all!.flatMap((child, index) => { const action = rowAction(child); return action ? [{ index, ...action }] : []; }) : [], [all, windowed]);
  const [stop, setStop] = useState(-1);
  // One position object per row, so a row that stays drawn is not re-rendered by a scroll.
  const positions = useRef(new Map<number, ReturnType<typeof rowPosition>>());
  const positionOf = (index: number, count: number) => {
    const known = positions.current.get(index);
    if (known && known['aria-setsize'] === count) return known;
    const next = rowPosition(index, count);
    positions.current.set(index, next);
    return next;
  };
  const tabStop = !windowed || !enabled ? -1 : actions.some(action => action.index === stop) ? stop : (actions.find(action => action.current) ?? actions[0])?.index ?? -1;
  const keyOf = useCallback((index: number) => (isValidElement(all![index]) ? (all![index] as ReactElement).key : null) ?? index, [all]);
  const keep = useMemo(() => tabStop >= 0 ? [tabStop] : NO_ROWS, [tabStop]);
  const rows = useVirtualRows({ count: all?.length ?? 0, enabled: windowed, estimate: variant === 'dense' ? 48 : 56, keyOf, keep });
  useEffect(() => {
    if (windowed) return;
    const rows = controls();
    const current = rows.find(node => node === document.activeElement) ?? rows.find(node => node.hasAttribute('aria-current')) ?? rows[0];
    for (const node of rows) node.tabIndex = !enabled || node === current ? 0 : -1;
  }, [enabled, children, windowed]);
  // Rows arrive as the list scrolls, so the windowed tab stop is restated after every draw.
  useLayoutEffect(() => {
    if (!windowed) return;
    for (const node of controls()) {
      const wanted = !enabled || rows.indexOf(node) === tabStop ? 0 : -1;
      if (node.tabIndex !== wanted) node.tabIndex = wanted;
    }
  });
  return <div className="fx-list-frame"><ul {...props} ref={node => { root.current = node; rows.container(node); }} style={rows.style ? { ...style, ...rows.style } : style} role="list" aria-label={label} data-list-root="" data-variant={variant} className={cx('fx-list', className)} onFocus={event => {
    onFocus?.(event);
    if (!enabled) return;
    if (windowed) {
      const index = (event.target as HTMLElement).matches('[data-list-action]') ? rows.indexOf(event.target as Node) : -1;
      if (index >= 0 && index !== stop) setStop(index);
      return;
    }
    const rowsNow = controls();
    if (rowsNow.includes(event.target as HTMLElement)) for (const node of rowsNow) node.tabIndex = node === event.target ? 0 : -1;
  }} onKeyDown={event => {
    onKeyDown?.(event);
    if (!enabled || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || isTypingTarget(event.target)) return;
    const targets = windowed ? actions.map(action => action.index) : controls();
    const at = windowed ? ((event.target as HTMLElement).matches('[data-list-action]') ? actions.findIndex(action => action.index === rows.indexOf(event.target as Node)) : -1) : (targets as HTMLElement[]).indexOf(event.target as HTMLElement);
    if (at < 0) return;
    let next = rove(event.key, targets.length, at, false);
    if (next !== null) search.current = { text: '', at: 0 };
    // A host that owns its single keys keeps them: without this the branch below
    // consumes every printable key and preventDefaults it, so the product's own
    // shortcuts never fire while focus is in the list.
    else if (typeahead && event.key.length === 1 && /\S/.test(event.key)) {
      const labels = windowed ? actions.map(action => action.title) : (targets as HTMLElement[]).map(node => node.dataset.textValue ?? '');
      const result = menuTypeahead(labels, at, event.key, search.current, Date.now());
      search.current = result;
      next = result.index;
    }
    if (next === null) return;
    event.preventDefault();
    if (windowed) rows.focusIndex(actions[next]!.index, row => row.querySelector<HTMLElement>('[data-list-action]'));
    else (targets as HTMLElement[])[next]?.focus();
  }}>{windowed ? virtualChildren(rows.plan, 'li', index => <RowPosition.Provider key={(all![index] as ReactElement | undefined)?.key ?? index} value={positionOf(index, all!.length)}>{all![index]}</RowPosition.Provider>) : children}</ul></div>;
}

export interface ListGroupProps extends ComponentProps<'li'> {
  /** Visible group heading and accessible name for its nested list. */
  label: string;
  /** Count beside the group heading. */
  count?: ReactNode;
  /** Supporting content at the trailing edge of the group heading. */
  aside?: ReactNode;
}
/** A labelled group of list rows with an optional count and supporting content. */
export function ListGroup({ label, count, aside, className, children, ...props }: ListGroupProps) {
  return <li {...props} className={cx('fx-list-group', className)}>
    <div className="fx-list-group-head"><span>{label}</span>{count != null && <span className="fx-count fx-list-count">{count}</span>}{aside != null && <span className="fx-list-group-aside">{aside}</span>}</div>
    <ul className="fx-list-group-items" role="list" aria-label={label}>{children}</ul>
  </li>;
}

interface RowSlots {
  /** Row name, also used for typeahead and the full-text tooltip. */
  title: string;
  /** Leading content outside the main action, allowing independent controls. */
  lead?: ReactNode;
  /** Secondary line beneath the row name. */
  sub?: ReactNode;
  /** Metadata beside the row text. */
  meta?: ReactNode;
  /** Trailing content outside the main action, allowing independent controls. */
  trail?: ReactNode;
  /** Marks the row as the current object with aria-current and the selection treatment. */
  current?: boolean;
  /** Adds a completion mark and spoken Done prefix. */
  done?: boolean;
  /** Adds a clock mark and spoken Needs attention prefix. */
  attention?: boolean;
  /** Lets a long title wrap onto more lines instead of ending in an ellipsis. */
  wrap?: boolean;
  /** Renders the main action through the supplied child element. */
  asChild?: boolean;
  /** Single element used as the row action when asChild is true; row content replaces its children. */
  children?: ReactElement;
}
type NativeRow<T extends 'a' | 'button' | 'div'> = Omit<ComponentProps<T>, 'title' | 'onSelect' | 'children'>;
export type ListItemProps = RowSlots & (
  | (NativeRow<'a'> & {
    /** Destination for a link row; unavailable for button and static rows. */
    href: string;
    /** Activation handler for a button row; unavailable for link and static rows. */
    onSelect?: never
  })
  | (NativeRow<'button'> & {
    /** Destination for a link row; unavailable for button and static rows. */
    href?: never;
    /** Activation handler for a button row; unavailable for link and static rows. */
    onSelect: (event: MouseEvent<HTMLButtonElement>) => void
  })
  | (NativeRow<'div'> & {
    /** Destination for a link row; unavailable for button and static rows. */
    href?: never;
    /** Activation handler for a button row; unavailable for link and static rows. */
    onSelect?: never
  })
);
/** The words inside a slot, for the tooltip of an end slot that ellipsises or, in a narrow list, keeps
 * only a dot or a face. A mark that prints a name from a prop (Person, Avatar) gives that name; a
 * control names itself, so its words are left out. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).filter(Boolean).join(' ');
  if (isValidElement(node)) {
    if (node.type === 'button' || node.type === 'a') return '';
    const props = node.props as { children?: ReactNode; name?: unknown };
    return textOf(props.children) || (typeof props.name === 'string' ? props.name : '');
  }
  return '';
}
/** A record row rendered as a link, action button or static content with separate leading and trailing slots. */
export function ListItem({ lead, title, sub, meta, trail, current, done, attention, wrap, className, href, onSelect, asChild, children, ...props }: ListItemProps) {
  const position = useContext(RowPosition);
  const m = useLocale().messages.lists;
  const content = <>
    <span className="fx-list-body"><span className="fx-list-title-line">
      {done && <span className="fx-list-done"><Icon name="check" /><span className="fx-sr-only">{m.done}</span></span>}
      {attention && <span className="fx-list-attention"><Icon name="clock" /><span className="fx-sr-only">{m.needsAttention}</span></span>}
      <span className="fx-list-title" title={title}>{title}</span>
    </span>{sub != null && <span className="fx-list-sub" title={typeof sub === 'string' ? sub : undefined}>{sub}</span>}</span>
    {meta != null && <span className="fx-list-meta" title={textOf(meta) || undefined}>{meta}</span>}
  </>;
  const shared = { className: cx('fx-list-main', className), 'aria-current': current ? 'true' as const : undefined, 'data-text-value': title };
  let main: ReactNode;
  if (asChild && children) main = slot(cloneElement(settled(children), undefined, content), { ...props, ...shared, ...(href !== undefined ? { href } : {}), 'data-list-action': '' });
  else if (href !== undefined) main = <a {...props as NativeRow<'a'>} {...shared} href={href} data-list-action="">{content}</a>;
  else if (onSelect) {
    const { onClick, ...native } = props as NativeRow<'button'>;
    main = <button type="button" {...native} {...shared} data-list-action="" onClick={event => { onClick?.(event); if (!event.defaultPrevented) onSelect(event); }}>{content}</button>;
  } else main = <div {...props as NativeRow<'div'>} {...shared}>{content}</div>;
  return <li className={cx('fx-list-item', current && 'fx-current')} data-done={done || undefined} data-attention={attention || undefined} data-wrap={wrap || undefined} {...position}>
    {lead != null && <span className="fx-list-lead">{lead}</span>}{main}{trail != null && <span className="fx-list-trail" title={textOf(trail) || undefined}>{typeof trail === 'string' || typeof trail === 'number' ? <span className="fx-list-end-text">{trail}</span> : trail}</span>}
  </li>;
}
