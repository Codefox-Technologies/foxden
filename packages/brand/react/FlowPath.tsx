"use client";

import { Fragment, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './cx';
import { flowKey, firstNode, placeOf, spotsOf, type FlowShapeNode } from './flow-path-state';
import { Icon, type IconName } from './icons';

/** One step of a flow: its mark, its words, its figures beside it, and, for a split, its two lanes. */
export interface FlowNode {
  id: string;
  icon?: IconName;
  /** A logo drawn in the mark's place instead of the icon (the service a step goes out through), 16 to 20px. */
  mark?: ReactNode;
  title: ReactNode;
  /** One line under the title. */
  detail?: ReactNode;
  /** What sits beside the card (figures, a chip): links in it keep their own keys. */
  aside?: ReactNode;
  /** A read-only path's step that opens a page of its own. */
  href?: string;
  /** A step that needs a look. */
  tone?: 'warning' | 'danger';
  /** A split: two lanes, side by side when there is room, that join again below it. */
  lanes?: readonly [FlowLane, FlowLane];
  /** A small word above the title, such as "Email 1". */
  kicker?: ReactNode;
  /** A small figure at the card's end, such as "8 here". */
  badge?: ReactNode;
  /** More inside the card under its words, such as its figures and a bar: phrasing content only (spans), since the card is a button. */
  body?: ReactNode;
  /** The canvas look's shape: "card", a wide card (the default), or "pill", a short rounded step (a wait, a split, an end). */
  shape?: 'card' | 'pill';
  /** The mark's colour: the accent's soft fill, or the ink's (what starts a flow). */
  markTone?: 'accent' | 'ink';
  /** Nothing goes on below this step (an end): the canvas look draws no arrow on from it, and a lane ending in it does not join below. */
  ends?: boolean;
}

export interface FlowLane {
  id: string;
  /** Its heading, which says when a step takes this lane ("Clicked", "No click recorded"). */
  label: string;
  nodes: readonly FlowNode[];
  /** The canvas look's tag at the top of the lane (a mark, its name, a count); its label when not given. */
  tag?: ReactNode;
  /** The canvas look: where the lane ends, under its last step (a "Finished" pill). A split both of whose lanes have a foot does not join below. */
  foot?: ReactNode;
}

interface FlowPathProps extends Omit<ComponentProps<'div'>, 'children' | 'onSelect'> {
  /** The path's accessible name, such as "Welcome series". */
  label: string;
  /** The steps in their order; a step with lanes splits the path. */
  nodes: readonly FlowNode[];
  /** Drawn above the first step (what starts the flow). */
  start?: ReactNode;
  /** Drawn below the last (how it ends). */
  finish?: ReactNode;
  /** The chosen step's id. */
  selected?: string | null;
  /** A step was pressed, or chosen with Enter or Space. */
  onSelect?: (id: string) => void;
  /** Draws the insert points and the move and remove controls, and takes Alt with the arrows and Delete. */
  editable?: boolean;
  /** An insert point was pressed: the product offers what to add there (`laneId` null on the main path). */
  onInsert?: (at: { laneId: string | null; index: number }) => void;
  /** Move a step up or down within its own lane. */
  onMove?: (id: string, by: -1 | 1) => void;
  /** Remove a step; the product offers Undo. */
  onRemove?: (id: string) => void;
  /** Small cards with no detail or figures: a thumbnail of the path. */
  compact?: boolean;
  /**
   * "list" (the default): the steps down one line with their figures beside them. "canvas": the steps centred, cards
   * and pills joined by arrows, a split's lanes side by side under their tags, as a canvas the product draws behind it
   * shows them; it is as wide as its steps need, so put it in something that scrolls.
   */
  look?: 'list' | 'canvas';
  /** The canvas look: drawn inside each arrow between steps (people moving along it); `index` is the place below it. */
  link?: (at: { laneId: string | null; index: number }) => ReactNode;
  /** The words the controls say, in the product's voice. */
  labels?: { insert?: string; moveUp?: string; moveDown?: string; remove?: string; emptyLane?: string };
}

const DEFAULT_LABELS = { insert: 'Add a step', moveUp: 'Move up', moveDown: 'Move down', remove: 'Remove', emptyLane: 'Nothing here: it goes on below' };
const NODE = '[data-flow-id]';

/**
 * A path of steps joined by a line, which can split into two lanes that join again below the split: an automation, a
 * sequence, a decision tree with no loops. Read only, or editable (insert points between steps, moves within a lane,
 * removal). One tab stop: Up and Down follow the path into and out of lanes, Left and Right cross between the two lanes
 * at the same depth, Home and End reach its ends, Enter or Space chooses; editable, Alt with Up or Down moves the step
 * and Delete removes it. Insert points are buttons Tab reaches. The product owns the steps and their words.
 */
export function FlowPath({ label, nodes, start, finish, selected = null, onSelect, editable = false, onInsert, onMove, onRemove, compact = false, look = 'list', link, labels, className, ...props }: FlowPathProps) {
  const words = { ...DEFAULT_LABELS, ...labels };
  const canvas = look === 'canvas' && !compact;
  const root = useRef<HTMLDivElement>(null);
  const known = new Set(spotsOf(nodes).map((s) => s.node.id));
  const [held, setHeld] = useState<string | null>(selected);
  const focus = held && known.has(held) ? held : selected && known.has(selected) ? selected : firstNode(nodes);
  const pending = useRef<string | null>(null);
  const interactive = Boolean(onSelect) || editable || spotsOf(nodes).some((s) => (s.node as FlowNode).href);

  useLayoutEffect(() => {
    if (!pending.current) return;
    const id = pending.current;
    pending.current = null;
    [...(root.current?.querySelectorAll<HTMLElement>(NODE) ?? [])].find((n) => n.dataset.flowId === id)?.focus();
  });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = (e.target as HTMLElement).closest<HTMLElement>(NODE);
    if (!from || !root.current?.contains(from)) return;
    const id = from.dataset.flowId!;
    const action = flowKey(nodes as readonly FlowShapeNode[], id, e, editable);
    if (!action) return;
    if (action.kind === 'select') {
      if (from.tagName === 'A' && e.key === 'Enter') return;
      e.preventDefault();
      if (from.tagName === 'A') from.click();
      else onSelect?.(id);
      return;
    }
    e.preventDefault();
    if (action.kind === 'focus') {
      setHeld(action.to);
      pending.current = action.to;
    } else if (action.kind === 'move') {
      pending.current = id;
      onMove?.(id, action.by);
    } else if (onRemove) {
      const order = spotsOf(nodes).map((s) => s.node.id);
      const at = order.indexOf(id);
      const neighbour = order[at + 1] ?? order[at - 1] ?? null;
      if (neighbour) {
        setHeld(neighbour);
        pending.current = neighbour;
      }
      onRemove(id);
    }
  };

  // An arrow between two steps with what the product draws along it and, editable, the insert point, whose words a
  // screen reader reads. The last arrow of a lane runs to its foot.
  const arrow = (laneId: string | null, index: number, tail = false) => (
    <li className="fx-flow-link" key={`link-${laneId ?? 'main'}-${index}`} data-tail={tail || undefined}>
      {link?.({ laneId, index })}
      {editable && onInsert ? (
        <button type="button" className="fx-flow-insert-button" onClick={() => onInsert({ laneId, index })}>
          <Icon name="plus" />
          <span className="fx-flow-insert-words">{words.insert}</span>
        </button>
      ) : null}
    </li>
  );

  const insert = (laneId: string | null, index: number) =>
    editable && onInsert ? (
      <li className="fx-flow-insert" key={`insert-${laneId ?? 'main'}-${index}`}>
        <button type="button" className="fx-flow-insert-button" onClick={() => onInsert({ laneId, index })}>
          <Icon name="plus" />
          {words.insert}
        </button>
      </li>
    ) : null;

  /** A split both of whose lanes end at their feet: nothing below it goes on from them. */
  const footed = (node: FlowNode | undefined) => Boolean(node?.lanes && node.lanes.every((lane) => lane.foot != null || lane.nodes[lane.nodes.length - 1]?.ends));
  /** Nothing below goes on from this step: an end, or a split whose lanes both end. */
  const stops = (node: FlowNode | undefined) => Boolean(node?.ends) || footed(node);

  /**
   * Arrows between the steps, one before the first when something sits above it, one after the last when something
   * follows; in a lane it runs on to the lane's foot.
   */
  const canvasList = (items: readonly FlowNode[], laneId: string | null, joins: boolean, foot = false): ReactNode => {
    const inLane = laneId !== null;
    const before = inLane || Boolean(start) || editable;
    const after = editable || (!stops(items[items.length - 1]) && (inLane ? joins || foot : Boolean(finish)));
    if (items.length === 0) return <ol className="fx-flow-list">{before ? arrow(laneId, 0, inLane && joins) : null}</ol>;
    return (
      <ol className="fx-flow-list">
        {before ? arrow(laneId, 0) : null}
        {items.map((node, index) => {
          const last = index === items.length - 1;
          return (
            <Fragment key={node.id}>
              <li className="fx-flow-item">
                {card(node)}
                {node.lanes ? lanes(node, !footed(node) && (!last || editable || (inLane ? joins : Boolean(finish)))) : null}
              </li>
              {!last ? arrow(laneId, index + 1) : after ? arrow(laneId, index + 1, inLane && joins) : null}
            </Fragment>
          );
        })}
      </ol>
    );
  };

  const lanes = (node: FlowNode, joins: boolean) => (
    <div className="fx-flow-lanes" data-joins={joins || undefined}>
      {node.lanes!.map((lane, i) => (
        <section key={lane.id} className="fx-flow-lane" data-lane={i === 0 ? 'first' : 'second'} aria-label={lane.label}>
          <p className="fx-flow-lane-label">{lane.tag ?? lane.label}</p>
          {canvasList(lane.nodes, lane.id, joins, lane.foot != null)}
          {lane.nodes.length || editable || lane.foot != null ? null : <p className="fx-flow-lane-empty">{words.emptyLane}</p>}
          {lane.foot != null ? <div className="fx-flow-foot">{lane.foot}</div> : null}
        </section>
      ))}
      {joins ? <span className="fx-flow-join" aria-hidden="true" /> : null}
    </div>
  );

  const list = (items: readonly FlowNode[], laneId: string | null): ReactNode => canvas ? canvasList(items, laneId, false) : (
    <ol className="fx-flow-list">
      {insert(laneId, 0)}
      {items.map((node, index) => (
        <Fragment key={node.id}>
          <li className="fx-flow-item">
            {card(node)}
            {node.lanes ? (
              <div className="fx-flow-lanes">
                {node.lanes.map((lane, i) => (
                  <section key={lane.id} className="fx-flow-lane" data-lane={i === 0 ? 'first' : 'second'} aria-label={lane.label}>
                    <p className="fx-flow-lane-label">{lane.label}</p>
                    {lane.nodes.length || editable ? list(lane.nodes, lane.id) : <p className="fx-flow-lane-empty">{words.emptyLane}</p>}
                  </section>
                ))}
              </div>
            ) : null}
          </li>
          {insert(laneId, index + 1)}
        </Fragment>
      ))}
    </ol>
  );

  const card = (node: FlowNode) => {
    const isSelected = node.id === selected;
    const body = canvas ? (
      <>
        {node.mark || node.icon ? <span className="fx-flow-mark" data-tone={node.markTone}>{node.mark ?? <Icon name={node.icon!} />}</span> : null}
        {node.kicker ? <span className="fx-flow-kicker">{node.kicker}</span> : null}
        <span className="fx-flow-title">{node.title}</span>
        {node.badge ? <span className="fx-flow-badge">{node.badge}</span> : null}
        {node.detail ? <span className="fx-flow-detail">{node.detail}</span> : null}
        {node.body ? <span className="fx-flow-body">{node.body}</span> : null}
      </>
    ) : (
      <>
        {node.mark || node.icon ? <span className="fx-flow-mark">{node.mark ?? <Icon name={node.icon!} />}</span> : null}
        <span className="fx-flow-words">
          <span className="fx-flow-title">{node.title}</span>
          {node.detail && !compact ? <span className="fx-flow-detail">{node.detail}</span> : null}
        </span>
      </>
    );
    const common = {
      className: 'fx-flow-card',
      'data-flow-id': node.id,
      tabIndex: interactive ? (node.id === focus ? 0 : -1) : undefined,
      onFocus: () => setHeld(node.id),
    };
    const place = editable ? placeOf(nodes as readonly FlowShapeNode[], node.id) : null;
    const siblings = place ? (place.laneId === null ? nodes : findLane(nodes, place.laneId)) : [];
    return (
      <div className="fx-flow-node" data-selected={isSelected || undefined} data-tone={node.tone} data-shape={canvas ? (node.shape ?? 'card') : undefined}>
        {node.href ? (
          <a {...common} href={node.href} aria-current={isSelected ? 'step' : undefined}>{body}</a>
        ) : interactive ? (
          <button {...common} type="button" aria-pressed={onSelect ? isSelected : undefined} onClick={() => onSelect?.(node.id)}>{body}</button>
        ) : (
          <div className="fx-flow-card">{body}</div>
        )}
        {node.aside && !compact ? <div className="fx-flow-aside">{node.aside}</div> : null}
        {editable && place ? (
          <span className="fx-flow-tools">
            {onMove ? (
              <>
                <button type="button" className="fx-flow-tool" tabIndex={-1} aria-label={words.moveUp} disabled={place.index === 0} onClick={() => onMove(node.id, -1)}><Icon name="arrow-up" /></button>
                <button type="button" className="fx-flow-tool" tabIndex={-1} aria-label={words.moveDown} disabled={place.index >= siblings.length - 1} onClick={() => onMove(node.id, 1)}><Icon name="arrow-down" /></button>
              </>
            ) : null}
            {onRemove ? <button type="button" className="fx-flow-tool" data-tone="danger" tabIndex={-1} aria-label={words.remove} onClick={() => onRemove(node.id)}><Icon name="trash-2" /></button> : null}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <div {...props} ref={root} role="group" aria-label={label} className={cx('fx-flow', className)} data-compact={compact || undefined} data-look={canvas ? 'canvas' : undefined} data-editable={editable || undefined} onKeyDown={interactive ? onKeyDown : undefined}>
      {start ? <div className="fx-flow-cap" data-at="start">{start}</div> : null}
      {list(nodes, null)}
      {finish ? <div className="fx-flow-cap" data-at="finish" data-loose={(canvas && !editable && stops(nodes[nodes.length - 1])) || undefined}>{finish}</div> : null}
    </div>
  );
}

function findLane(nodes: readonly FlowNode[], laneId: string): readonly FlowNode[] {
  for (const n of nodes) {
    if (!n.lanes) continue;
    for (const lane of n.lanes) {
      if (lane.id === laneId) return lane.nodes;
      const deeper = findLane(lane.nodes, laneId);
      if (deeper.length) return deeper;
    }
  }
  return [];
}

export interface FlowCapProps {
  /** The cap's mark, from the library's icons ("zap" for what starts a flow, "flag" for how it ends). */
  icon?: IconName;
  /** A drawing in the mark's place, as a step's `mark` (a product's own mark where a product starts the flow). */
  mark?: ReactNode;
  /** A small word above the title ("Starts when"). */
  kicker?: ReactNode;
  /** What the cap says: the trigger, or how people leave. */
  title: ReactNode;
  /** One more line under the title. */
  detail?: ReactNode;
  /** A small figure at the card's end ("66 since 2 Oct"). */
  badge?: ReactNode;
  /** The mark's colour: the accent's soft fill, or the ink's (what starts a flow). */
  markTone?: 'accent' | 'ink';
  /** "card" (the default) or "pill", as the steps are drawn. */
  shape?: 'card' | 'pill';
  /** The cap is the chosen one: it wears the chosen step's edge. */
  selected?: boolean;
  /** Pressed: the cap is chosen like a step (what starts the flow, how it ends). Without it the cap is read only. */
  onSelect?: () => void;
}

/**
 * The canvas look's cap: a card above the first step or below the last (what starts the flow, how it ends), drawn as
 * the steps are, for `start` and `finish`. Its own tab stop when it can be chosen; not one of the path's arrow-key steps.
 */
export function FlowCap({ icon, mark, kicker, title, detail, badge, markTone, shape = 'card', selected = false, onSelect }: FlowCapProps) {
  const inner = (
    <>
      {mark || icon ? <span className="fx-flow-mark" data-tone={mark ? undefined : markTone}>{mark ?? <Icon name={icon!} />}</span> : null}
      {kicker ? <span className="fx-flow-kicker">{kicker}</span> : null}
      <span className="fx-flow-title">{title}</span>
      {badge ? <span className="fx-flow-badge">{badge}</span> : null}
      {detail ? <span className="fx-flow-detail">{detail}</span> : null}
    </>
  );
  return (
    <div className="fx-flow-node" data-selected={selected || undefined} data-shape={shape}>
      {onSelect ? <button type="button" className="fx-flow-card" aria-pressed={selected} onClick={onSelect}>{inner}</button> : <div className="fx-flow-card">{inner}</div>}
    </div>
  );
}

