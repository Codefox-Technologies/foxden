"use client";

import { useEffect, useId, useLayoutEffect, useRef, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { place, type Align, type Side } from './overlay';
import { slot } from './slot';
import { useOpenState } from './open-state';
import { useKeydown } from './use-keydown';
import { cx } from './cx';
import { useLocale } from './locale';

/** A non-modal preview using Popover's shared `place` positioner and top layer.
 * Pointer previews never move focus. Escape returns focus only from inside
 * the card, and suppresses reopening. The trigger keeps its link behaviour. */
export interface HoverCardProps extends Omit<ComponentProps<'div'>, 'children' | 'content'> {
  /** Single element receiving hover, focus and accessibility handlers; its link behaviour is retained. */
  trigger: ReactElement;
  /** Preview content shown in the non-modal card. */
  content: ReactNode;
  /** Delay before opening in milliseconds; defaults to 350. */
  openDelay?: number;
  /** Delay before closing after pointer and focus leave in milliseconds; defaults to 200. */
  closeDelay?: number;
  /** Controlled visibility of the preview. */
  open?: boolean;
  /** Initial visibility when uncontrolled; defaults to closed. */
  defaultOpen?: boolean;
  /** Called with the requested preview visibility. */
  onOpenChange?: (open: boolean) => void;
  /** Preferred side of the trigger; defaults to bottom and may flip to fit. */
  side?: Side;
  /** Alignment along the trigger edge; defaults to start. */
  align?: Align;
  /** Gap from the trigger in CSS pixels; defaults to 6. */
  sideOffset?: number;
}
/** A hover and focus preview that preserves the trigger's navigation and keeps pointer opening from moving focus. */
export function HoverCard({ trigger, content, openDelay = 350, closeDelay = 200, open: controlled, defaultOpen, onOpenChange, side = 'bottom', align = 'start', sideOffset = 6, className, ref, id: suppliedId, onPointerEnter, onPointerLeave, onFocus, onBlur, onKeyDown, ...props }: HoverCardProps) {
  const [open, setOpen] = useOpenState({ open: controlled, defaultOpen, onOpenChange });
  const anchor = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismissed = useRef(false);
  const hovering = useRef(false);
  const autoId = useId();
  const id = suppliedId ?? autoId;
  const preview = useLocale().messages.overlays.recordPreview;
  const cancel = () => { clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => () => clearTimeout(timer.current), []);
  const contains = (node: Node | null) => !!node && (!!anchor.current?.contains(node) || !!panel.current?.contains(node));
  const show = () => {
    cancel();
    if (dismissed.current) return;
    timer.current = setTimeout(() => { timer.current = undefined; setOpen(true); }, openDelay);
  };
  const leave = () => {
    cancel();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (hovering.current || contains(document.activeElement)) return;
      dismissed.current = false;
      setOpen(false);
    }, closeDelay);
  };
  const escape = () => {
    cancel();
    dismissed.current = true;
    if (panel.current?.contains(document.activeElement)) anchor.current?.focus();
    if (open) setOpen(false);
  };
  useKeydown(event => {
    if (event.defaultPrevented || event.key !== 'Escape') return;
    if (!open && timer.current === undefined) return;
    if (open) {
      const panels = [...document.querySelectorAll<HTMLElement>('.fx-popover[popover]:not([hidden]):not([data-leaving])')];
      if (panels.at(-1) !== panel.current) return;
      event.preventDefault(); event.stopPropagation();
    }
    escape();
  }, { inModal: true });
  useLayoutEffect(() => {
    const node = panel.current;
    const target = anchor.current;
    if (!open || !node || !target) return;
    if (typeof node.showPopover === 'function') node.showPopover();
    const position = () => {
      const spot = place(target.getBoundingClientRect(), node.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, { side, align, offset: sideOffset });
      node.style.top = `${spot.top}px`;
      node.style.left = `${spot.left}px`;
      node.dataset.side = spot.side;
      node.dataset.align = align;
    };
    position();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    resize?.observe(node);
    resize?.observe(target);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      resize?.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, side, align, sideOffset]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (contains(event.target as Node)) return;
      cancel(); dismissed.current = true; setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, setOpen]);
  return <>
    {slot(trigger, {
      ref: anchor,
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
      onPointerEnter: () => { hovering.current = true; dismissed.current = false; show(); },
      onPointerLeave: () => { hovering.current = false; leave(); },
      onFocus: show,
      onBlur: (event: { relatedTarget: Node | null }) => { if (!contains(event.relatedTarget)) { dismissed.current = false; leave(); } },
    })}
    {open && <div {...props} id={id} role="dialog" aria-label={props['aria-label'] ?? preview} popover="manual" tabIndex={-1} className={cx('fx-popover', 'fx-hover-card', className)} ref={node => {
      panel.current = node;
      if (typeof ref === 'function') return ref(node);
      if (ref) ref.current = node;
    }} onPointerEnter={event => { onPointerEnter?.(event); hovering.current = true; cancel(); }} onPointerLeave={event => { onPointerLeave?.(event); hovering.current = false; leave(); }} onFocus={event => { onFocus?.(event); cancel(); }} onBlur={event => {
      onBlur?.(event);
      if (!contains(event.relatedTarget)) { dismissed.current = false; leave(); }
    }} onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); escape();
    }}>{content}</div>}
  </>;
}
