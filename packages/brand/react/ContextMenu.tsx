"use client";

import { useId, useRef, useState, type ComponentProps, type ReactElement, type ReactNode, type MouseEvent, type KeyboardEvent } from 'react';
import { Menu, MenuContent, MenuItem, MenuSeparator } from './Popover';
import { slot } from './slot';
import { cx } from './cx';
import { useLocale } from './locale';

export type ContextMenuItem = {
  /** Stable key identifying the menu action. */
  id: string;
  /** Menu action content. */
  label: ReactNode;
  /** Called when the action is selected. */
  onSelect?: () => void;
  /** Disables user interaction. */
  disabled?: boolean;
  /** Use "danger" for a destructive action. */
  tone?: 'danger';
  /** Adds a dividing rule before this action. */
  separatorBefore?: boolean;
};
export interface ContextMenuProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** Element receiving context-menu and keyboard opening handlers. */
  trigger: ReactElement;
  /** Action records, or Menu children for richer choices and sections. */
  items: readonly ContextMenuItem[] | ReactNode;
  /** Accessible menu name; defaults to "Actions". */
  label?: string;
  /** Prevents the custom menu opening and leaves the browser menu available. */
  disabled?: boolean;
}
/** Pointer and keyboard entry to the existing Menu. Pass Menu choice children
 * as items when the menu needs radio or checkbox values, sections or links.
 */
export function ContextMenu({ trigger, items, label, disabled, className, onContextMenu, onKeyDown, ref, ...props }: ContextMenuProps) {
  const id = useId(); const target = useRef<HTMLElement>(null); const anchor = useRef<HTMLSpanElement>(null);
  const [point, setPoint] = useState<{ left: number; top: number }>();
  const actions = useLocale().messages.overlays.actions;
  const open = (left: number, top: number) => { if (!disabled) setPoint({ left, top }); };
  return <Menu anchorRef={anchor} open={!!point} onOpenChange={next => { if (!next) { setPoint(undefined); target.current?.focus(); } }}>
    {slot(trigger, { ...props, ref: (node: HTMLDivElement | null) => { target.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }, tabIndex: 0, className: cx('fx-context-trigger', className), 'aria-haspopup': 'menu', 'aria-expanded': !!point, 'aria-controls': point ? id : undefined,
      onContextMenu: (event: MouseEvent<HTMLDivElement>) => { onContextMenu?.(event); if (event.defaultPrevented || disabled) return; event.preventDefault(); open(event.clientX, event.clientY); },
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => { onKeyDown?.(event); if (event.defaultPrevented || disabled) return; if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); open(rect.left, rect.bottom); } },
    })}
    <span ref={anchor} tabIndex={-1} className="fx-context-anchor" style={point} onFocus={() => target.current?.focus()} />
    <MenuContent id={id} aria-label={label ?? actions} sideOffset={0}>{Array.isArray(items) ? (items as readonly ContextMenuItem[]).map(item => <span key={item.id}>{item.separatorBefore && <MenuSeparator />}<MenuItem disabled={item.disabled} tone={item.tone} onSelect={item.onSelect}>{item.label}</MenuItem></span>) : items as ReactNode}</MenuContent>
  </Menu>;
}
