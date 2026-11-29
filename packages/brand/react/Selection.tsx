"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { Checkbox, type CheckboxProps } from './Choice';
import { Button } from './controls';
import { useConfirm } from './Dialog';
import { cx } from './cx';
import { useLocale } from './locale';
import { allState, prunePicked, runBulkAction, toggleAll, togglePick, type BulkAction } from './bulk-select';

/** Selection belongs to the displayed, eligible ids. A provider connects boxes
 * to one hook without a DOM id convention. Controlled selections report prunes
 * too, so a filter can never leave an invisible record in a bulk action.
 */
export interface BulkSelectOptions {
  /** Controlled set of selected eligible row IDs. */
  value?: ReadonlySet<string>;
  /** Initial selected IDs for uncontrolled use; defaults to an empty set. */
  defaultValue?: ReadonlySet<string>;
  /** Reports selection changes, including removal of IDs no longer eligible. */
  onValueChange?: (picked: Set<string>) => void;
}
/** Manages selection and Shift ranges over the displayed eligible IDs. */
export function useBulkSelect(ids: readonly string[], { value, defaultValue, onValueChange }: BulkSelectOptions = {}) {
  const [own, setOwn] = useState(() => new Set(defaultValue));
  const anchor = useRef<string | undefined>(undefined);
  const raw = value ?? own;
  const picked = prunePicked(ids, raw);
  const latest = useRef({ ids, raw, value, onValueChange });
  latest.current = { ids, raw, value, onValueChange };
  const change = (next: Set<string>) => {
    if (latest.current.value === undefined) setOwn(next);
    latest.current.onValueChange?.(next);
  };
  // Identity-stable content keys avoid loops when callers construct ids inline.
  const idsKey = JSON.stringify(ids);
  const rawKey = JSON.stringify([...raw]);
  useEffect(() => {
    const { ids, raw } = latest.current;
    const next = prunePicked(ids, raw);
    if (next.size !== raw.size) change(next);
    if (anchor.current && !ids.includes(anchor.current)) anchor.current = undefined;
  }, [idsKey, rawKey]);
  return {
    /** Selected IDs after removing records outside the eligible list. */
    picked,
    /** Number of eligible records currently selected. */
    count: picked.size,
    /** Number of eligible records available for selection. */
    total: ids.length,
    /** Aggregate checkbox state over all eligible records. */
    state: allState(ids, picked),
    /** Returns whether an eligible record is selected. */
    has: (id: string) => picked.has(id),
    /** Returns whether a record belongs to the displayed eligible list. */
    eligible: (id: string) => ids.includes(id),
    /** Toggles a record, optionally applying a checked state to the range from the last anchor. */
    toggle(id: string, range = false, checked?: boolean) {
      const current = latest.current;
      change(togglePick(current.ids, current.raw, id, { anchor: anchor.current, range, checked }));
      if (current.ids.includes(id)) anchor.current = id;
    },
    /** Selects every eligible record or clears a complete selection, then resets the range anchor. */
    toggleAll() { change(toggleAll(latest.current.ids, latest.current.raw)); anchor.current = undefined; },
    /** Clears all selected records and resets the range anchor. */
    clear() { change(new Set()); anchor.current = undefined; },
  };
}
export type BulkSelection = ReturnType<typeof useBulkSelect>;
const SelectionContext = createContext<BulkSelection | null>(null);
/** Shares one bulk selection with descendant row and select-all checkboxes. */
export function BulkSelectionProvider({ selection, children }: {
  /** Selection returned by useBulkSelect for the displayed rows. */
  selection: BulkSelection;
  /** Checkboxes and other content sharing this selection. */
  children: ReactNode;
}) {
  return <SelectionContext.Provider value={selection}>{children}</SelectionContext.Provider>;
}
function useSelection(selection?: BulkSelection) {
  const context = useContext(SelectionContext);
  const resolved = selection ?? context;
  if (!resolved) throw new Error('PickAll and PickBox need a BulkSelectionProvider or selection prop');
  return resolved;
}
export interface PickAllProps extends Omit<CheckboxProps, 'checked' | 'defaultChecked' | 'indeterminate'> {
  /** Explicit selection; otherwise uses the nearest BulkSelectionProvider. */
  selection?: BulkSelection;
}
/** Selects or clears all eligible rows and shows partial selection as indeterminate. */
export function PickAll({ selection: supplied, 'aria-label': ariaLabel, onChange, disabled, className, ...props }: PickAllProps) {
  const selection = useSelection(supplied);
  const m = useLocale().messages.table;
  const label = ariaLabel ?? m.selectAllRows;
  return <Checkbox {...props} className={cx('fx-pick-all', className)} aria-label={label} checked={selection.state === 'all'} indeterminate={selection.state === 'some'} aria-checked={selection.state === 'some' ? 'mixed' : selection.state === 'all'} disabled={disabled || !selection.total}
    onChange={event => { onChange?.(event); if (!event.defaultPrevented) selection.toggleAll(); }} />;
}
export interface PickBoxProps extends Omit<PickAllProps, 'id'> {
  /** Eligible record ID to select, distinct from the checkbox DOM ID. */
  id: string;
  /** DOM ID for the checkbox, for explicit label association. */
  inputId?: string;
}
/** A row selection checkbox that supports Shift ranges and overlays a leading tile. */
export function PickBox({ id, inputId, selection: supplied, 'aria-label': ariaLabel, onChange, onClick, className, disabled, ...props }: PickBoxProps) {
  const selection = useSelection(supplied);
  const m = useLocale().messages.table;
  const label = ariaLabel ?? m.selectRow(id);
  const shift = useRef(false);
  return <span className="fx-pick-overlay" data-picking={selection.count > 0 || undefined}>
    <Checkbox {...props} id={inputId} value={props.value ?? id} aria-label={label} checked={selection.has(id)} className={cx('fx-pick-box', className)} disabled={disabled || !selection.eligible(id)}
      onClick={event => { shift.current = event.shiftKey; onClick?.(event); }}
      onChange={event => { onChange?.(event); if (!event.defaultPrevented) selection.toggle(id, shift.current, event.currentTarget.checked); shift.current = false; }} />
  </span>;
}
export type BulkBarAction = BulkAction & {
  /** Visible action name, also used as the action's React key. */
  label: string;
  /** Optional icon before the action label. */
  icon?: ReactNode;
} & (
  | {
  /** Marks a destructive action and requires a confirmation prompt when true. */
  destructive: true;
  /** Required confirmation prompt shown before a destructive action runs. */
  confirm: NonNullable<BulkAction['confirm']>;
}
  | {
  /** Marks a destructive action and requires a confirmation prompt when true. */
  destructive?: false;
}
);
export interface BulkBarProps extends ComponentProps<'div'> {
  /** Number of currently selected rows; zero hides the bar but keeps its status mounted. */
  count: number;
  /** Total eligible rows, included in the spoken selection count. */
  total: number;
  /** Optional context beside the selection count. */
  note?: ReactNode;
  /** Clears the selection when the clear button is pressed. */
  onClear: () => void;
  /** Actions applied to the selection, with optional confirmation and disabled state. */
  actions: readonly BulkBarAction[];
}
/** Shows selected-row actions, prevents concurrent runs and announces failures.
 * Keep it mounted and let a zero count hide it: its status is mounted before the first
 * pick, so "1 selected" is announced, which a region created with its words is not. When
 * the bar leaves with the focus inside it (Clear selection, or an action that removed the
 * picked rows), the focus goes to the select-all box, else to the table's scroll region. */
export function BulkBar({ count, total, note, onClear, actions, className, ref, ...props }: BulkBarProps) {
  const confirm = useConfirm();
  const m = useLocale().messages.table;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<string>();
  const bar = useRef<HTMLDivElement>(null);
  const holds = useRef(false);
  const shown = count > 0;
  // Where focus goes home is read while the bar is drawn; by the time it leaves, React may
  // already have detached it, and a removed element fires no blur, so `holds` still knows.
  useLayoutEffect(() => {
    if (!shown) return;
    const frame = bar.current?.closest('.fx-table-frame') ?? bar.current?.parentElement;
    return () => {
      if (!holds.current) return;
      holds.current = false;
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        (frame?.querySelector<HTMLElement>('.fx-pick-all input:not(:disabled)') ?? frame?.querySelector<HTMLElement>('.fx-table-scroll'))?.focus();
      });
    };
  }, [shown]);
  const act = async (action: BulkBarAction) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try { await runBulkAction(action, confirm); }
    catch (reason) { setError(reason instanceof Error ? reason.message : m.actionFailed); }
    finally { lock.current = false; setBusy(false); }
  };
  return <>
    <span className="fx-sr-only" role="status" aria-live="polite" aria-atomic="true">{shown ? m.selectionStatus(count, total) : ''}</span>
    {shown && <div {...props} ref={node => { bar.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} className={cx('fx-toolbar-band', 'fx-bulk-bar', className)} role="region" aria-label={props['aria-label'] ?? m.bulkActions} aria-busy={busy || undefined}
      onFocus={event => { props.onFocus?.(event); holds.current = true; }} onBlur={event => { props.onBlur?.(event); if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) holds.current = false; }}>
      <span className="fx-bulk-count">{m.selectedCount(count)}<span className="fx-table-caption-hidden">{m.ofTotal(total)}</span></span>
      {note != null && <span className="fx-bulk-note">{note}</span>}
      {/* Busy is aria-disabled, not disabled: the pressed action keeps its focus while it runs,
          and a confirmation's dialog has somewhere to give it back to. */}
      <div className="fx-bulk-actions">{actions.map(action => <Button key={action.label} size="sm" variant={action.destructive ? 'danger' : 'secondary'} disabled={action.disabled} aria-disabled={busy || undefined} onClick={() => void act(action)}>{action.icon}{action.label}</Button>)}
        <Button size="sm" variant="ghost" aria-disabled={busy || undefined} onClick={() => { if (!lock.current) onClear(); }}>{m.clearSelection}</Button>
      </div>
      {error && <span className="fx-bulk-error" role="alert">{error}</span>}
    </div>}
  </>;
}

/** Keep the seam at the measured edge, even after fonts or column widths change. */
export function TableScroller({ wide, maxHeight, label, children }: {
  /** Number of pinned leading columns; changes trigger seam remeasurement. */
  wide: number;
  /** Maximum scroll-region height, in pixels for numbers or any CSS length string. */
  maxHeight?: CSSProperties['maxHeight'];
  /** Accessible name of the scrollable table region. */
  label: string;
  /** Table whose first column is measured for the pinned-column seam. */
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = ref.current;
    const table = scroller?.querySelector('table');
    if (!scroller || !table) return;
    const measure = () => {
      const first = table.rows[0]?.cells[0];
      scroller.style.setProperty('--fx-table-first-width', `${first?.getBoundingClientRect().width ?? 0}px`);
      scroller.dataset.scrolled = Math.abs(scroller.scrollLeft) > 0 ? 'true' : 'false';
      scroller.tabIndex = table.scrollWidth > scroller.clientWidth || scroller.scrollHeight > scroller.clientHeight ? 0 : -1;
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    resize.observe(table);
    if (table.rows[0]?.cells[0]) resize.observe(table.rows[0].cells[0]);
    const mutations = new MutationObserver(measure);
    mutations.observe(table, { childList: true, subtree: true });
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => { resize.disconnect(); mutations.disconnect(); scroller.removeEventListener('scroll', measure); };
  }, [wide]);
  return <div ref={ref} className="fx-table-scroll" role="region" aria-label={label} tabIndex={0} style={{ maxHeight }}>{children}</div>;
}

const CONTROL = 'a,button,input,label,select,textarea,summary,[role="button"],[role="link"],[contenteditable]:not([contenteditable="false"]),[data-row-control]';
/** Extends a row's link or open action to non-interactive cells without adding a tab stop. */
export function OpenRow({ href, onOpen, onClick, ...props }: ComponentProps<'tr'> & {
  /** Row destination; modifier-click opens it in a new tab. */
  href?: string;
  /** Handles an ordinary row click instead of following href when supplied. */
  onOpen?: ComponentProps<'tr'>['onClick'];
}) {
  const open = (event: MouseEvent<HTMLTableRowElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || (event.target as Element).closest(CONTROL) || window.getSelection()?.toString()) return;
    if (href && (event.ctrlKey || event.metaKey)) { window.open(href, '_blank', 'noopener,noreferrer'); return; }
    if (onOpen) { onOpen(event); return; }
    // Clicking the real link preserves a framework router and native link semantics.
    const link = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a[href]')].find(link => link.getAttribute('href') === href);
    if (link) link.click();
    else if (href) window.location.assign(href);
  };
  return <tr {...props} data-href={href} data-openable={!!onOpen || undefined} onClick={open} />;
}
