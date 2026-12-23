/** Keys on a block's frame act on the block; keys inside what the block holds are the product's. */

type BlockKeyAction =
  | { kind: 'move'; by: -1 | 1 }
  | { kind: 'step'; by: -1 | 1 }
  | { kind: 'edge'; to: 'first' | 'last' }
  | { kind: 'remove' }
  | { kind: 'open' }
  | { kind: 'close' };

/**
 * Alt with an arrow moves it, an arrow alone steps to the next block, Delete or Backspace removes it, Enter opens
 * it, Escape lets it go.
 */
export function blockKey(event: { key: string; altKey: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; isComposing?: boolean }): BlockKeyAction | null {
  if (event.isComposing || event.ctrlKey || event.metaKey) return null;
  const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
  if (event.altKey) return vertical && !event.shiftKey ? { kind: 'move', by: vertical } : null;
  if (event.shiftKey) return null;
  if (vertical) return { kind: 'step', by: vertical };
  if (event.key === 'Home') return { kind: 'edge', to: 'first' };
  if (event.key === 'End') return { kind: 'edge', to: 'last' };
  if (event.key === 'Delete' || event.key === 'Backspace') return { kind: 'remove' };
  if (event.key === 'Enter') return { kind: 'open' };
  if (event.key === 'Escape') return { kind: 'close' };
  return null;
}

/** Where something dropped on block `index` goes: before it in its upper half, after it in its lower half. */
export function dropIndex(index: number, pointerY: number, block: { top: number; height: number }): number {
  return pointerY < block.top + block.height / 2 ? index : index + 1;
}

/** The block to focus after one at `index` of `total` is removed: the one that took its place, else the one before. */
export function afterRemoval(index: number, total: number): number | null {
  if (total <= 1) return null;
  return index < total - 1 ? index : index - 1;
}
