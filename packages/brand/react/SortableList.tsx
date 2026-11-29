"use client";

import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { isTypingTarget } from './keys';
import { moveItem, reachableIndex, moveAnnouncement, pastMiddle, reorderKey } from './sortable-state';
import { motionEase, motionMs } from './motion-tokens';
import { useLocale } from './locale';

/** The id every reorder glide carries, so a new move retargets only these and never a product's own. */
const GLIDE = 'sortable-glide';

/** Fennec's pointer reorder, Alt with arrows and nudge buttons. Drag previews
 * stay local until release; Escape cancels. Stable IDs keep focus with a record.
 * A locked row is a barrier. Native props and ref reach the ordered list. */
export interface SortableRecord {
  /** Stable unique record ID used to preserve focus during reordering. */
  id: string;
  /** Record name used in move controls and spoken reorder announcements. */
  label: string;
  /** Prevents moving this row or moving other rows across it. */
  locked?: boolean;
}
export interface SortableListProps<T extends SortableRecord> extends Omit<ComponentProps<'ol'>, 'children'> {
  /** Accessible name of the ordered list. */
  label: string;
  /** Controlled records in their displayed order. */
  items?: readonly T[];
  /** Initial records for uncontrolled use; defaults to an empty list. */
  defaultItems?: readonly T[];
  /** Reports the committed order after a drag, keyboard move or nudge. */
  onReorder?: (items: T[]) => void;
  /** Renders a record's content with its zero-based displayed index. */
  renderItem: (item: T, index: number) => ReactNode;
  /** Disables drag handles, keyboard reordering and nudge buttons. */
  disabled?: boolean;
}
/** Reorders records by pointer, Alt with arrow keys or nudge buttons, with spoken feedback. */
export function SortableList<T extends SortableRecord>({ label, items: controlled, defaultItems = [], onReorder, renderItem, disabled, className, ref, onKeyDown, ...props }: SortableListProps<T>) {
  const [own, setOwn] = useState<readonly T[]>(defaultItems);
  const items = controlled ?? own;
  const m = useLocale().messages.lists;
  const [drag, setDrag] = useState<{ id: string; order: T[] } | null>(null);
  const [said, setSaid] = useState({ text: '', serial: 0 });
  const root = useRef<HTMLOListElement>(null);
  const release = useRef<(() => void) | null>(null);
  const pendingFocus = useRef<{ id: string; order?: string } | null>(null);
  const latest = useRef({ items, disabled });
  // Where each row was drawn just before a reorder this list caused; the next layout glides from there.
  const glideFrom = useRef<Map<string, number> | null>(null);
  latest.current = { items, disabled };
  const hint = useId();
  useImperativeHandle(ref, () => root.current!, []);
  useEffect(() => () => release.current?.(), []);
  const drawn = drag?.order ?? items;
  const orderKey = drawn.map(item => item.id).join('\u0000');
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    if (pendingFocus.current.order !== undefined && pendingFocus.current.order !== orderKey) return;
    const row = [...(root.current?.querySelectorAll<HTMLElement>('[data-sort-id]') ?? [])].find(node => node.dataset.sortId === pendingFocus.current?.id);
    row?.querySelector<HTMLButtonElement>('[data-sort-grip]')?.focus();
    pendingFocus.current = null;
  }, [orderKey, said.serial]);
  // FLIP: the moved row and the rows it displaced start where they were drawn and settle into their new
  // places over --fx-motion on --fx-ease. A row still gliding from the last step starts from where it is
  // now, so a quick run of moves never jumps. Reduced motion (a duration under 1ms) skips it.
  useLayoutEffect(() => {
    const first = glideFrom.current;
    glideFrom.current = null;
    const list = root.current;
    if (!first || !list || typeof list.animate !== 'function') return;
    const duration = motionMs(list, '--fx-motion');
    if (duration < 1) return;
    const easing = motionEase(list);
    for (const row of list.querySelectorAll<HTMLElement>(':scope > [data-sort-id]')) {
      const from = first.get(row.dataset.sortId!);
      if (from === undefined) continue;
      for (const running of row.getAnimations()) if (running.id === GLIDE) running.cancel();
      const by = from - row.getBoundingClientRect().top;
      if (Math.abs(by) < 0.5) continue;
      row.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { id: GLIDE, duration, easing });
    }
  }, [orderKey]);
  const rememberRows = () => {
    glideFrom.current = new Map([...(root.current?.querySelectorAll<HTMLElement>(':scope > [data-sort-id]') ?? [])].map(row => [row.dataset.sortId!, row.getBoundingClientRect().top]));
  };
  const announce = (text: string) => setSaid(previous => ({ text, serial: previous.serial + 1 }));
  const settle = (next: T[], id: string) => {
    const at = next.findIndex(item => item.id === id);
    if (at < 0) return;
    pendingFocus.current = { id, order: next.map(item => item.id).join('\u0000') };
    if (controlled === undefined) setOwn(next);
    onReorder?.(next);
    announce(moveAnnouncement(next[at]!.label, at, next.length, m));
  };
  const nudge = (id: string, by: -1 | 1) => {
    if (disabled || drag) return;
    const at = items.findIndex(item => item.id === id);
    const to = reachableIndex(items.map(item => !!item.locked), at, at + by);
    if (to !== at) { rememberRows(); settle(moveItem(items, at, to), id); }
  };
  return <div className="fx-sortable-frame">
    <p id={hint} className="fx-sr-only">{m.reorderHint}</p>
    <ol {...props} ref={root} role="list" aria-label={label} aria-describedby={[props['aria-describedby'], hint].filter(Boolean).join(' ')} className={cx('fx-sortable', className)} onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || isTypingTarget(event.target)) return;
      const by = reorderKey({ ...event, isComposing: event.nativeEvent.isComposing });
      const row = (event.target as HTMLElement).closest<HTMLElement>('[data-sort-id]');
      if (by === null || !row || row.closest('ol') !== root.current) return;
      event.preventDefault();
      nudge(row.dataset.sortId!, by);
    }}>
      {drawn.map((item, index) => <li key={item.id} data-sort-id={item.id} data-dragging={drag?.id === item.id || undefined} className="fx-sortable-item">
        <button type="button" data-sort-grip="" className="fx-sortable-grip" disabled={disabled || item.locked} aria-label={m.reorder(item.label)} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onPointerDown={event => {
          if (event.button !== 0 || disabled || item.locked || drag) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          const pointerId = event.pointerId;
          const initial = items;
          let order = [...items];
          const from = order.findIndex(row => row.id === item.id);
          const controller = new AbortController();
          let last: PointerEvent | null = null;
          let frame = 0;
          const stop = () => { controller.abort(); cancelAnimationFrame(frame); release.current = null; };
          release.current = stop;
          const finish = (commit: boolean) => {
            stop();
            if (!commit && order.findIndex(row => row.id === item.id) !== from) rememberRows();
            setDrag(null);
            pendingFocus.current = { id: item.id };
            // A caller replacing the records during a drag wins over its stale preview.
            if (commit && latest.current.items === initial && !latest.current.disabled && order.findIndex(row => row.id === item.id) !== from) settle(order, item.id);
            else announce(commit ? m.orderUnchanged(item.label) : m.reorderCancelled(item.label));
          };
          const move = (pointer: PointerEvent) => {
            if (pointer.pointerId !== pointerId) return;
            last = pointer;
            const over = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest<HTMLElement>('[data-sort-id]');
            if (!over || over.closest('ol') !== root.current) return;
            const at = order.findIndex(row => row.id === item.id);
            const target = order.findIndex(row => row.id === over.dataset.sortId);
            if (target < 0 || target === at) return;
            const past = pastMiddle(at, target, pointer.clientY, over.getBoundingClientRect());
            const to = reachableIndex(order.map(row => !!row.locked), at, past ? target : target - Math.sign(target - at));
            if (to === at) return;
            order = moveItem(order, at, to);
            rememberRows();
            setDrag({ id: item.id, order });
          };
          const scroll = () => {
            if (last) {
              const y = last.clientY;
              const delta = y < 72 ? (y - 72) / 3 : y > window.innerHeight - 72 ? (y - window.innerHeight + 72) / 3 : 0;
              if (delta) { window.scrollBy(0, Math.max(-24, Math.min(24, delta))); move(last); }
            }
            frame = requestAnimationFrame(scroll);
          };
          setDrag({ id: item.id, order });
          frame = requestAnimationFrame(scroll);
          window.addEventListener('pointermove', move, { signal: controller.signal });
          window.addEventListener('pointerup', pointer => { if (pointer.pointerId === pointerId) finish(true); }, { signal: controller.signal });
          window.addEventListener('pointercancel', pointer => { if (pointer.pointerId === pointerId) finish(false); }, { signal: controller.signal });
          window.addEventListener('keydown', key => {
            if (key.key !== 'Escape') return;
            key.preventDefault(); key.stopImmediatePropagation(); finish(false);
          }, { capture: true, signal: controller.signal });
        }}><Icon name="grip" /></button>
        <div className="fx-sortable-content">{renderItem(item, index)}</div>
        <div className="fx-sortable-actions">
          <button type="button" className="fx-sortable-nudge" disabled={disabled || !!drag || reachableIndex(items.map(row => !!row.locked), index, index - 1) === index} aria-label={m.moveUp(item.label)} onClick={() => nudge(item.id, -1)}><Icon name="chevron-up" /></button>
          <button type="button" className="fx-sortable-nudge" disabled={disabled || !!drag || reachableIndex(items.map(row => !!row.locked), index, index + 1) === index} aria-label={m.moveDown(item.label)} onClick={() => nudge(item.id, 1)}><Icon name="chevron-down" /></button>
        </div>
      </li>)}
    </ol>
    <p role="status" aria-live="polite" aria-atomic="true" className="fx-sr-only"><span key={said.serial}>{said.text}</span></p>
  </div>;
}
