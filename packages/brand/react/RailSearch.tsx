"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { cx } from './cx';
import { Icon } from './icons';
import { Kbd } from './Kbd';
import { openPalette, toggleSidebar } from './keys';
import { useLocale } from './locale';

export interface RailSearchProps extends Omit<ComponentProps<'input'>, 'type' | 'size'> {
  /** Accessible name and default placeholder; defaults to messages.rail.search, Search in English. */
  label?: string;
  /** Shows a 44px icon button that expands the rail or opens the palette; defaults to false. */
  collapsed?: boolean;
  /** Reports input edits after the native onChange handler, unless prevented. */
  onValueChange?: (value: string) => void;
  /** Opens the command palette; defaults to the suite openPalette event. */
  onOpenPalette?: () => void;
}
const useMeasure = typeof window === 'undefined' ? useEffect : useLayoutEffect;
/** A rail search field with platform key hints and a collapsed icon button; native input props pass through. */
export function RailSearch({ label: ownLabel, collapsed = false, onOpenPalette = () => openPalette(), onValueChange, className, ref, onChange, onFocus, disabled, readOnly, ...props }: RailSearchProps) {
  const m = useLocale().messages.rail;
  const label = ownLabel ?? m.search;
  const input = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const focusAfterExpand = useRef(false);
  useMeasure(() => {
    if (!collapsed && focusAfterExpand.current) { input.current?.focus(); focusAfterExpand.current = false; }
  }, [collapsed]);
  const [visible, setVisible] = useState(true);
  useMeasure(() => {
    const element = frame.current;
    if (!element) return;
    // Rail mounts both desktop and drawer slots. Only the visible search may
    // claim '/', otherwise the hidden desktop input wins on a phone.
    const measure = () => setVisible(element.getClientRects().length > 0);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={frame} className="fx-rail-search-frame"><div className={cx('fx-rail-search', className)} data-collapsed={collapsed || undefined} data-disabled={disabled || undefined} data-readonly={readOnly || undefined}>
    <Icon name="search" className="fx-rail-search-glyph" />
    <input {...props} ref={element => { input.current = element; if (typeof ref === 'function') return ref(element); if (ref) ref.current = element; }}
      className="fx-rail-search-input" type="search" hidden={collapsed} aria-label={props['aria-label'] ?? label} placeholder={props.placeholder ?? label}
      disabled={disabled} readOnly={readOnly} data-fx-search={visible && !disabled && !collapsed || undefined} title={collapsed ? label : props.title}
      onFocus={onFocus}
      onChange={event => { onChange?.(event); if (!event.defaultPrevented) onValueChange?.(event.currentTarget.value); }} />
    {collapsed ? <button type="button" className="fx-rail-search-expand" aria-label={label} title={label} disabled={disabled} data-fx-search={visible && !disabled || undefined} onClick={event => {
      if (event.currentTarget.closest('.fx-rail-collapsed')) { focusAfterExpand.current = true; toggleSidebar(); }
      else onOpenPalette();
    }}><Icon name="search" /></button> : <button type="button" className="fx-rail-search-palette" aria-label={m.openPalette} title={m.openPalette} disabled={disabled} onClick={onOpenPalette}><Kbd keys={['mod', 'k']} /></button>}
  </div></div>;
}
