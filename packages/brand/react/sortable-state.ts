import { LISTS_MESSAGES, type ListsMessages } from './messages/lists.ts';

/** Fennec's reorder arithmetic, independent of React, pointer events and saving. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return next;
  next.splice(to, 0, next.splice(from, 1)[0]!);
  return next;
}

/** A locked row is a barrier as well as a row that cannot itself move. */
export function reachableIndex(locked: readonly boolean[], from: number, target: number): number {
  if (!Number.isInteger(from) || !Number.isInteger(target) || from < 0 || from >= locked.length || locked[from]) return from;
  const to = Math.max(0, Math.min(locked.length - 1, target));
  const step = Math.sign(to - from);
  let at = from;
  while (at !== to && !locked[at + step]) at += step;
  return at;
}

export function moveAnnouncement(label: string, index: number, total: number, words: Pick<ListsMessages, 'moved'> = LISTS_MESSAGES): string {
  return words.moved(label, index + 1, total);
}
export function pastMiddle(from: number, to: number, y: number, row: { top: number; height: number }): boolean {
  return to > from ? y >= row.top + row.height / 2 : y <= row.top + row.height / 2;
}
export function reorderKey(event: { key: string; altKey: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; isComposing?: boolean }): -1 | 1 | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return null;
  return event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : null;
}
