/** Immutable selection over the visible, eligible ids, in their displayed order.
 * A range adopts the clicked box's new state, and never resurrects hidden rows.
 */
import type { ConfirmOptions } from './overlay';

export function prunePicked(ids: readonly string[], picked: ReadonlySet<string>): Set<string> {
  return new Set(ids.filter(id => picked.has(id)));
}
export function allState(ids: readonly string[], picked: ReadonlySet<string>): 'none' | 'some' | 'all' {
  const count = ids.filter(id => picked.has(id)).length;
  return count === 0 ? 'none' : count === ids.length ? 'all' : 'some';
}
export function toggleAll(ids: readonly string[], picked: ReadonlySet<string>): Set<string> {
  return allState(ids, picked) === 'all' ? new Set() : new Set(ids);
}
export function togglePick(ids: readonly string[], picked: ReadonlySet<string>, id: string, options: { anchor?: string; range?: boolean; checked?: boolean } = {}): Set<string> {
  const next = prunePicked(ids, picked);
  const end = ids.indexOf(id);
  if (end < 0) return next;
  const start = options.range && options.anchor !== undefined ? ids.indexOf(options.anchor) : -1;
  const checked = options.checked ?? !picked.has(id);
  const affected = start < 0 ? [id] : ids.slice(Math.min(start, end), Math.max(start, end) + 1);
  for (const key of affected) checked ? next.add(key) : next.delete(key);
  return next;
}

export interface BulkAction {
  disabled?: boolean;
  confirm?: string | ConfirmOptions;
  onAction: () => void | Promise<void>;
}
/** The caller supplies useConfirm. Await the decision before any mutation. */
export async function runBulkAction(action: BulkAction, confirm: (prompt: string | ConfirmOptions) => Promise<boolean>): Promise<boolean> {
  if (action.disabled || (action.confirm && !await confirm(action.confirm))) return false;
  await action.onAction();
  return true;
}
