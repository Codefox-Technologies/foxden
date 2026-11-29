"use client";

import { Children, Fragment, cloneElement, isValidElement, useCallback, useLayoutEffect, useMemo, useRef, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { useVirtualRows, virtualChildren } from './use-virtual-rows';
import { shouldVirtualise, type VirtualSetting } from './virtual-rows';

/** A table body drawn a window at a time, for a Table of thousands of rows.
 * It is its own client module so Table, THead, TBody, Tr and Td stay server
 * components: choosing VirtualTBody over TBody is the opt-in. Spacers are rows
 * with one cell across every column; every drawn row carries aria-rowindex and
 * the table aria-rowcount, so a screen reader still hears "row 4,212 of
 * 10,001". Give the Table `layout="fixed"` (or widths on its headings): with
 * automatic layout the columns would size to whichever rows happen to be drawn. */
export interface VirtualTBodyProps extends ComponentProps<'tbody'> {
  /** Windows the rows past 200 (the default, true) or past the number given; false draws every row, as TBody does. */
  virtual?: VirtualSetting;
  /** Header rows above the body, counted into each row's aria-rowindex; defaults to 1. */
  headRows?: number;
  /** A row's height in pixels before it is measured; defaults to 44. */
  estimate?: number;
}

function rowsIn(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap(child => isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment ? rowsIn(child.props.children) : [child]);
}
/** Columns a row spans, from its cells' colSpan, so a spacer crosses exactly the table. */
function columnsOf(row: ReactNode): number {
  if (!isValidElement<{ children?: ReactNode }>(row)) return 1;
  return Math.max(1, rowsIn(row.props.children).reduce<number>((sum, cell) => sum + (isValidElement<{ colSpan?: number }>(cell) ? cell.props.colSpan ?? 1 : 0), 0));
}

/** A tbody that draws only the rows near the viewport once there are more than 200, keeping the table's row count spoken. */
export function VirtualTBody({ virtual = true, headRows = 1, estimate = 44, children, ref, style, ...props }: VirtualTBodyProps) {
  const rows = useMemo(() => rowsIn(children), [children]);
  const windowed = shouldVirtualise(rows.length, virtual);
  const keyOf = useCallback((index: number) => (rows[index] as ReactElement | undefined)?.key ?? index, [rows]);
  const body = useRef<HTMLTableSectionElement | null>(null);
  // One numbered copy per row, so a row that stays drawn is not re-rendered by a scroll.
  const numbered = useMemo(() => new Map<number, ReactNode>(), [rows, headRows]);
  const virtualRows = useVirtualRows({ count: rows.length, enabled: windowed, estimate, keyOf });
  // The table's own count and the head rows' places; a product's own values win.
  const ownsCount = useRef(false);
  useLayoutEffect(() => {
    const table = body.current?.closest('table');
    if (!windowed || !table) return;
    if (ownsCount.current || !table.hasAttribute('aria-rowcount')) { table.setAttribute('aria-rowcount', String(headRows + rows.length)); ownsCount.current = true; }
    [...(table.tHead?.rows ?? [])].forEach((row, index) => { if (!row.hasAttribute('aria-rowindex')) row.setAttribute('aria-rowindex', String(index + 1)); });
  }, [windowed, headRows, rows.length]);
  const setRef = (node: HTMLTableSectionElement | null) => {
    body.current = node;
    virtualRows.container(node);
    if (typeof ref === 'function') return ref(node);
    if (ref) ref.current = node;
  };
  return <tbody role="rowgroup" {...props} ref={setRef} style={virtualRows.style ? { ...style, ...virtualRows.style } : style}>
    {windowed ? virtualChildren(virtualRows.plan, 'tr', index => {
      if (!numbered.has(index)) {
        const row = rows[index];
        numbered.set(index, isValidElement(row) ? cloneElement(row as ReactElement<{ 'aria-rowindex'?: number }>, { 'aria-rowindex': headRows + index + 1 }) : row);
      }
      return numbered.get(index);
    }, columnsOf(rows[0])) : children}
  </tbody>;
}
