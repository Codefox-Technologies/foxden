"use client";

import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { afterRemoval, blockKey, dropIndex } from './block-canvas-state';
import { cx } from './cx';
import { Icon } from './icons';
import { useLocale } from './locale';
import { motionEase, motionMs } from './motion-tokens';
import { Tooltip } from './Popover';
import { moveItem, pastMiddle } from './sortable-state';

/** One block on the canvas: a stable id, and the name its controls and announcements use ("Heading", "Image"). */
export interface CanvasBlock {
  id: string;
  label: string;
}

interface BlockCanvasProps<T extends CanvasBlock> extends Omit<ComponentProps<'div'>, 'children' | 'onDrop' | 'onSelect'> {
  /** Accessible name of the canvas, such as "Email". */
  label: string;
  /** The blocks in their order. */
  blocks: readonly T[];
  /** The selected block's id, or null. */
  selected?: string | null;
  /** Called with a block's id when it is pressed, focused and opened, or null when the canvas's own ground is pressed. */
  onSelect?: (id: string | null) => void;
  /**
   * Draws what a block holds. Editable content inside it keeps its own keys; the frame around it is the library's.
   * `proposed` is true on the block `proposed` names: draw the proposal there, read only, in place of its own content.
   */
  renderBlock: (block: T, state: { selected: boolean; index: number; proposed: boolean }) => ReactNode;
  /** The new order after a drag, Alt with an arrow, or a move button; the moved block second. */
  onReorder?: (blocks: T[], moved: T) => void;
  /** The block's Duplicate control; omit it and none is drawn. */
  onDuplicate?: (block: T) => void;
  /** The block's Remove control and the Delete key; omit it and neither is offered. */
  onRemove?: (block: T) => void;
  /** An insert point between blocks was pressed, at this index (0 is before the first): the product offers what to add. */
  onInsert?: (index: number) => void;
  /** Something the product lets drag in (a PaletteItem) was dropped, at this index. */
  onDrop?: (index: number, data: DataTransfer) => void;
  /** Which drags the canvas takes, by their data types; text/plain (a PaletteItem's) by default. */
  acceptDrop?: (types: readonly string[]) => boolean;
  /** What an empty canvas shows above its one insert point. */
  empty?: ReactNode;
  /** Draws every block read only: no frame controls, no keys, no drops. */
  disabled?: boolean;
  /**
   * The chosen block's frame: "outline" (a dashed edge on hover, the accent's when chosen, the controls above its
   * corner) or "tagged" (the accent's edge with the block's name on a tag at its top corner and the controls inside
   * the other, as a page builder draws a hero). Defaults to "outline".
   */
  frame?: "outline" | "tagged";
  /**
   * One block holding a proposal (a model's words in its place, until a person uses them or keeps their own): its id,
   * the tag's words ("From the studio") and the tag's controls (Use it, Keep mine). The frame wears a dashed accent
   * edge with the tag at its top corner, whether chosen or not; the block's own controls stay away until it is settled.
   */
  proposed?: { id: string; tag: string; actions: ReactNode } | null;
}

/** A new move retargets only the glides that carry this id. */
const GLIDE = 'block-glide';
const FRAME = '[data-block-id]';

/** Puts the keyboard on a block's frame, by id: after the product inserts one, say. */
export function focusBlock(root: HTMLElement | null, id: string): void {
  [...(root?.querySelectorAll<HTMLElement>(FRAME) ?? [])].find(node => node.dataset.blockId === id)?.focus();
}

/**
 * An ordered list of blocks a person builds a document from: each selectable and editable in place, reorderable by
 * dragging its handle or with Alt and the arrows, duplicable and removable, with an insert point between every two.
 * A palette's items can be dragged onto it too. The product draws each block's content and keeps the list; the
 * canvas draws the frame, the controls, the insert points and the drop line, and says each change aloud.
 */
export function BlockCanvas<T extends CanvasBlock>({
  label, blocks, selected = null, onSelect, renderBlock, onReorder, onDuplicate, onRemove, onInsert, onDrop,
  acceptDrop = types => types.includes('text/plain'), empty, disabled, frame = 'outline', proposed = null, className, ...props
}: BlockCanvasProps<T>) {
  const m = useLocale().messages.blocks;
  const hint = useId();
  const root = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; order: T[] } | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [said, setSaid] = useState({ text: '', serial: 0 });
  const pendingFocus = useRef<string | null>(null);
  const glideFrom = useRef<Map<string, number> | null>(null);
  const release = useRef<(() => void) | null>(null);
  const latest = useRef(blocks);
  latest.current = blocks;
  useEffect(() => () => release.current?.(), []);

  const drawn = drag?.order ?? blocks;
  const orderKey = drawn.map(block => block.id).join('\u0000');
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const id = pendingFocus.current;
    pendingFocus.current = null;
    focusBlock(root.current, id);
  });
  // FLIP: blocks a move displaced settle into their new places over --fx-motion; reduced motion skips it.
  useLayoutEffect(() => {
    const first = glideFrom.current;
    glideFrom.current = null;
    const node = root.current;
    if (!first || !node || typeof node.animate !== 'function') return;
    const duration = motionMs(node, '--fx-motion');
    if (duration < 1) return;
    const easing = motionEase(node);
    for (const frame of node.querySelectorAll<HTMLElement>(FRAME)) {
      const from = first.get(frame.dataset.blockId!);
      if (from === undefined) continue;
      for (const running of frame.getAnimations()) if (running.id === GLIDE) running.cancel();
      const by = from - frame.getBoundingClientRect().top;
      if (Math.abs(by) >= 0.5) frame.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { id: GLIDE, duration, easing });
    }
  }, [orderKey]);

  const remember = () => {
    glideFrom.current = new Map([...(root.current?.querySelectorAll<HTMLElement>(FRAME) ?? [])].map(frame => [frame.dataset.blockId!, frame.getBoundingClientRect().top]));
  };
  const announce = (text: string) => setSaid(previous => ({ text, serial: previous.serial + 1 }));
  const commit = (next: T[], moved: T) => {
    pendingFocus.current = moved.id;
    onReorder?.(next, moved);
    announce(m.moved(moved.label, next.findIndex(block => block.id === moved.id) + 1, next.length));
  };
  const nudge = (block: T, by: -1 | 1) => {
    if (disabled || drag || !onReorder) return;
    const at = blocks.findIndex(item => item.id === block.id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= blocks.length) return;
    remember();
    commit(moveItem(blocks, at, to), block);
  };
  const remove = (block: T) => {
    if (disabled || !onRemove) return;
    const at = blocks.findIndex(item => item.id === block.id);
    const next = afterRemoval(at, blocks.length);
    const neighbour = next === null ? null : blocks.filter(item => item.id !== block.id)[next];
    if (neighbour) pendingFocus.current = neighbour.id;
    onRemove(block);
    announce(m.removed(block.label));
  };
  const step = (from: HTMLElement, to: 'previous' | 'next' | 'first' | 'last') => {
    const frames = [...(root.current?.querySelectorAll<HTMLElement>(FRAME) ?? [])].filter(frame => frame.closest('.fx-block-canvas') === root.current);
    const at = frames.indexOf(from);
    const target = to === 'first' ? frames[0] : to === 'last' ? frames[frames.length - 1] : frames[at + (to === 'next' ? 1 : -1)];
    target?.focus();
  };

  const startDrag = (block: T, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || disabled || drag || !onReorder) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const pointerId = event.pointerId;
    const initial = blocks;
    let order = [...blocks];
    const from = order.findIndex(item => item.id === block.id);
    const controller = new AbortController();
    let last: PointerEvent | null = null;
    let frameRequest = 0;
    const stop = () => { controller.abort(); cancelAnimationFrame(frameRequest); release.current = null; };
    release.current = stop;
    const finish = (keep: boolean) => {
      stop();
      const at = order.findIndex(item => item.id === block.id);
      if (!keep && at !== from) remember();
      setDrag(null);
      pendingFocus.current = block.id;
      if (keep && latest.current === initial && at !== from) commit(order, block);
      else announce(keep ? m.unchanged(block.label) : m.cancelled(block.label));
    };
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      last = pointer;
      const over = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest<HTMLElement>(FRAME);
      if (!over || over.closest('.fx-block-canvas') !== root.current) return;
      const at = order.findIndex(item => item.id === block.id);
      const target = order.findIndex(item => item.id === over.dataset.blockId);
      if (target < 0 || target === at) return;
      const to = pastMiddle(at, target, pointer.clientY, over.getBoundingClientRect()) ? target : target - Math.sign(target - at);
      if (to === at) return;
      order = moveItem(order, at, to);
      remember();
      setDrag({ id: block.id, order });
    };
    const scroll = () => {
      if (last) {
        const scroller = root.current?.closest<HTMLElement>('[data-scroll-root], .fx-workspace-canvas') ?? null;
        const box = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
        const y = last.clientY;
        const delta = y < box.top + 64 ? (y - box.top - 64) / 3 : y > box.bottom - 64 ? (y - box.bottom + 64) / 3 : 0;
        if (delta) { (scroller ?? document.scrollingElement)?.scrollBy(0, Math.max(-24, Math.min(24, delta))); move(last); }
      }
      frameRequest = requestAnimationFrame(scroll);
    };
    setDrag({ id: block.id, order });
    frameRequest = requestAnimationFrame(scroll);
    window.addEventListener('pointermove', move, { signal: controller.signal });
    window.addEventListener('pointerup', pointer => { if (pointer.pointerId === pointerId) finish(true); }, { signal: controller.signal });
    window.addEventListener('pointercancel', pointer => { if (pointer.pointerId === pointerId) finish(false); }, { signal: controller.signal });
    window.addEventListener('keydown', key => { if (key.key === 'Escape') { key.preventDefault(); key.stopImmediatePropagation(); finish(false); } }, { capture: true, signal: controller.signal });
  };

  /** Where a drag over the canvas would land: the insert point nearest the pointer. */
  const landing = (event: DragEvent<HTMLDivElement>): number => {
    const frames = [...(root.current?.querySelectorAll<HTMLElement>(FRAME) ?? [])].filter(frame => frame.closest('.fx-block-canvas') === root.current);
    for (const [index, frame] of frames.entries()) {
      const box = frame.getBoundingClientRect();
      if (event.clientY < box.bottom) return dropIndex(index, event.clientY, box);
    }
    return frames.length;
  };
  const dropping = !disabled && !!onDrop;

  const insertPoint = (index: number) => (onInsert || dropping) && !disabled ? (
    <div className="fx-block-insert" data-active={dropAt === index || undefined} data-first={blocks.length === 0 || undefined} data-edge={blocks.length > 0 && (index === 0 || index === blocks.length) ? '' : undefined}>
      {onInsert && <Tooltip content={m.insertAt(index + 1)}>
        <button type="button" className="fx-block-insert-button" aria-label={blocks.length === 0 ? m.insertFirst : m.insertAt(index + 1)} onClick={() => onInsert(index)}>
          <Icon name="plus" />{blocks.length === 0 && <span>{m.insertFirst}</span>}
        </button>
      </Tooltip>}
      {dropAt === index && <span className="fx-block-drop">{m.dropHere}</span>}
    </div>
  ) : null;

  return <div {...props} ref={root} className={cx('fx-block-canvas', className)} role="region" aria-label={label} aria-describedby={hint} data-dragging={drag ? '' : undefined} data-frame={frame === 'tagged' ? 'tagged' : undefined}
    onPointerDown={event => { props.onPointerDown?.(event); if (event.target === event.currentTarget) onSelect?.(null); }}
    onDragOver={dropping ? event => { if (!acceptDrop([...event.dataTransfer.types])) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; setDropAt(landing(event)); } : undefined}
    onDragLeave={dropping ? event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null); } : undefined}
    onDrop={dropping ? event => { if (!acceptDrop([...event.dataTransfer.types])) return; event.preventDefault(); event.stopPropagation(); const at = landing(event); setDropAt(null); onDrop!(at, event.dataTransfer); } : undefined}>
    <p id={hint} className="fx-sr-only">{m.canvasHint}</p>
    {blocks.length === 0 && empty != null && <div className="fx-block-empty">{empty}</div>}
    {insertPoint(0)}
    {drawn.map((block, index) => {
      const isSelected = block.id === selected;
      const isProposed = proposed?.id === block.id;
      return <Fragment key={block.id}>
        <div className="fx-block" data-block-id={block.id} data-selected={isSelected || undefined} data-dragging={drag?.id === block.id || undefined} data-proposed={isProposed || undefined}
          tabIndex={disabled ? undefined : 0} role="group" aria-roledescription="block" aria-label={block.label} aria-current={isSelected || undefined}
          onPointerDownCapture={() => { if (!disabled && !isSelected) onSelect?.(block.id); }}
          onFocus={event => { if (!disabled && event.target === event.currentTarget && !isSelected) onSelect?.(block.id); }}
          onKeyDown={event => {
            // A canvas inside a block (a column's) answers for its own blocks.
            if (disabled || (event.target as HTMLElement).closest(FRAME) !== event.currentTarget) return;
            const onFrame = event.target === event.currentTarget;
            const onTool = (event.target as HTMLElement).closest('.fx-block-tools') !== null;
            if (!onFrame && !onTool) {
              // Escape hands the keyboard back to the frame, even when handled: a rich-text engine marks every key it saw.
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.focus(); }
              return;
            }
            if (event.defaultPrevented) return;
            const action = blockKey({ ...event, isComposing: event.nativeEvent.isComposing });
            if (!action) return;
            if (!onFrame && action.kind !== 'move') return;
            event.preventDefault();
            if (action.kind === 'move') nudge(block, action.by);
            else if (action.kind === 'step') step(event.currentTarget, action.by < 0 ? 'previous' : 'next');
            else if (action.kind === 'edge') step(event.currentTarget, action.to);
            else if (action.kind === 'remove') remove(block);
            else if (action.kind === 'open') {
              onSelect?.(block.id);
              event.currentTarget.querySelector<HTMLElement>('[contenteditable="true"], input, textarea, select, [data-block-focus]')?.focus();
            } else onSelect?.(null);
          }}>
          {!disabled && frame === 'tagged' && !isProposed && <span className="fx-block-tag" aria-hidden="true">{block.label}</span>}
          {isProposed && <div className="fx-block-proposal" role="group" aria-label={`${proposed!.tag}: ${block.label}`} onPointerDown={event => event.stopPropagation()}>
            <span className="fx-block-proposal-tag">{proposed!.tag}</span>
            {proposed!.actions}
          </div>}
          {!disabled && !isProposed && <div className="fx-block-tools" onPointerDown={event => event.stopPropagation()}>
            {onReorder && <Tooltip content={m.move(block.label)}>
              <button type="button" className="fx-block-tool fx-block-grip" aria-label={m.move(block.label)} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onPointerDown={event => startDrag(block, event)}><Icon name="grip-vertical" /></button>
            </Tooltip>}
            <span className="fx-block-name" aria-hidden="true">{block.label}</span>
            {onReorder && <>
              <Tooltip content={m.moveUp(block.label)}><button type="button" className="fx-block-tool" aria-label={m.moveUp(block.label)} disabled={index === 0 || !!drag} onClick={() => nudge(block, -1)}><Icon name="chevron-up" /></button></Tooltip>
              <Tooltip content={m.moveDown(block.label)}><button type="button" className="fx-block-tool" aria-label={m.moveDown(block.label)} disabled={index === drawn.length - 1 || !!drag} onClick={() => nudge(block, 1)}><Icon name="chevron-down" /></button></Tooltip>
            </>}
            {onDuplicate && <Tooltip content={m.duplicate(block.label)}><button type="button" className="fx-block-tool" aria-label={m.duplicate(block.label)} onClick={() => { onDuplicate(block); announce(m.duplicated(block.label)); }}><Icon name="copy" /></button></Tooltip>}
            {onRemove && <Tooltip content={m.remove(block.label)}><button type="button" className="fx-block-tool" data-tone="danger" aria-label={m.remove(block.label)} onClick={() => remove(block)}><Icon name="trash-2" /></button></Tooltip>}
          </div>}
          <div className="fx-block-body">{renderBlock(block, { selected: isSelected, index, proposed: isProposed })}</div>
        </div>
        {insertPoint(index + 1)}
      </Fragment>;
    })}
    <p role="status" aria-live="polite" aria-atomic="true" className="fx-sr-only"><span key={said.serial}>{said.text}</span></p>
  </div>;
}

/** One row of a builder's outline: the block's id, its name, and its mark. */
export interface OutlineBlock {
  id: string;
  label: string;
  icon?: ReactNode;
}

interface BlockOutlineProps extends Omit<ComponentProps<'ol'>, 'onSelect'> {
  /** The list's accessible name, such as "On this page". */
  label: string;
  /** The blocks in the canvas's order. */
  blocks: readonly OutlineBlock[];
  /** The chosen block's id, or null. */
  selected?: string | null;
  /** Called with a block's id when its row is pressed: the product chooses it and brings it into view on the canvas. */
  onSelect: (id: string) => void;
}

/**
 * A builder's blocks as a list in the canvas's order, beside the canvas: each a row with its mark and name, the chosen
 * one marked, so a long page is crossed in one press. Pressing a row chooses its block; moving blocks stays the
 * canvas's. Each row is a button in the tab order, the chosen one `aria-current`.
 */
export function BlockOutline({ label, blocks, selected = null, onSelect, className, ...props }: BlockOutlineProps) {
  return <ol {...props} className={cx('fx-block-outline', className)} aria-label={label}>
    {blocks.map(block => <li key={block.id}>
      <button type="button" className="fx-block-outline-row" aria-current={block.id === selected ? 'true' : undefined} onClick={() => onSelect(block.id)}>
        {block.icon != null && <span className="fx-block-outline-mark" aria-hidden="true">{block.icon}</span>}
        <span className="fx-block-outline-name">{block.label}</span>
      </button>
    </li>)}
  </ol>;
}
