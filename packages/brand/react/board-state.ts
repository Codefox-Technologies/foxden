import { moveItem, reorderKey } from './sortable-state.ts';
import { logicalKey, type LocaleDirection } from './locale-defaults.ts';
import { BOARD_MESSAGES, type BoardMessages } from './messages/board.ts';

/** Board moves are immutable. Limits describe workload, never refuse a move.
 * Indices address the final column after removing the card from its source.
 */
export interface BoardRecord { id: string; title: string; value?: number; disabled?: boolean }
export interface BoardLane<T extends BoardRecord = BoardRecord> {
  id: string; title: string; items: readonly T[]; limit?: number; disabled?: boolean;
  /** The column's true number of records when it holds only some of them (loaded in part); defaults to the
   * records it holds, and never counts fewer. A move carries one record with it. */
  count?: number;
  /** Cannot receive a card (a column nothing may be dropped into) but may still give one up; `disabled` locks both ways. */
  noDrop?: boolean;
}
export interface BoardMove { cardId: string; columnId: string; index: number }
export function columnSummary(column: { items: readonly BoardRecord[]; limit?: number; count?: number }) {
  const count = Math.max(column.count ?? 0, column.items.length);
  return { count, total: column.items.reduce((sum, item) => sum + (Number.isFinite(item.value) ? item.value! : 0), 0), overLimit: column.limit !== undefined && count > column.limit, limit: column.limit };
}
export function moveCard<C extends BoardLane>(columns: readonly C[], move: BoardMove): readonly C[] {
  const from = columns.findIndex(column => column.items.some(item => item.id === move.cardId));
  const to = columns.findIndex(column => column.id === move.columnId);
  if (from < 0 || to < 0 || !Number.isFinite(move.index) || columns[from]!.disabled || columns[to]!.disabled || (from !== to && columns[to]!.noDrop)) return columns;
  const source = columns[from]!;
  const at = source.items.findIndex(item => item.id === move.cardId);
  const item = source.items[at]!;
  if (item.disabled) return columns;
  const index = Math.max(0, Math.min(columns[to]!.items.length - (from === to ? 1 : 0), Math.trunc(move.index)));
  if (from === to && at === index) return columns;
  if (from === to) return columns.map((column, i) => i === from ? { ...column, items: moveItem(column.items, at, index) } : column);
  return columns.map((column, i) => {
    if (i === from) return { ...column, items: column.items.filter(row => row.id !== item.id), ...(column.count !== undefined && { count: column.count - 1 }) };
    if (i !== to) return column;
    const items = [...column.items];
    items.splice(index, 0, item);
    return { ...column, items, ...(column.count !== undefined && { count: column.count + 1 }) };
  });
}
/** What a move says once it has happened, in the board's words. */
export function boardAnnouncement(columns: readonly BoardLane[], cardId: string, words: Pick<BoardMessages, 'moved'> = BOARD_MESSAGES): string {
  const column = columns.find(lane => lane.items.some(item => item.id === cardId));
  if (!column) return '';
  const index = column.items.findIndex(item => item.id === cardId);
  return words.moved(column.items[index]!.title, column.title, index + 1, column.items.length);
}
/** Under rtl the columns run from the right, so Alt+ArrowLeft moves a card to the next column. */
export function boardKeyMove(columns: readonly BoardLane[], cardId: string, event: Parameters<typeof reorderKey>[0], direction: LocaleDirection = 'ltr'): BoardMove | null {
  const lane = columns.findIndex(column => column.items.some(item => item.id === cardId));
  if (lane < 0 || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return null;
  const column = columns[lane]!;
  const at = column.items.findIndex(item => item.id === cardId);
  const delta = reorderKey(event);
  let move: BoardMove;
  if (delta !== null) {
    if (at + delta < 0 || at + delta >= column.items.length) return null;
    move = { cardId, columnId: column.id, index: at + delta };
  } else {
    const key = logicalKey(event.key, direction);
    const next = key === 'ArrowLeft' ? lane - 1 : key === 'ArrowRight' ? lane + 1 : -1;
    if (!columns[next]) return null;
    move = { cardId, columnId: columns[next]!.id, index: columns[next]!.items.length };
  }
  return moveCard(columns, move) === columns ? null : move;
}
/** What an Alt+arrow that moves nothing says, so the keyboard user hears why: the card is
 * already at that edge, or it or the column it would go to is locked. Null for any key that
 * is not a card move, and for a move that will happen. Under rtl the edges swap, as the
 * columns do. */
export function boardStay(columns: readonly BoardLane[], cardId: string, event: Parameters<typeof reorderKey>[0], direction: LocaleDirection = 'ltr',
  words: Pick<BoardMessages, 'alreadyFirst' | 'alreadyLast' | 'alreadyFirstColumn' | 'alreadyLastColumn' | 'cannotMove'> = BOARD_MESSAGES): string | null {
  const lane = columns.findIndex(column => column.items.some(item => item.id === cardId));
  if (lane < 0 || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return null;
  const column = columns[lane]!;
  const at = column.items.findIndex(item => item.id === cardId);
  const title = column.items[at]!.title;
  const delta = reorderKey(event);
  const key = logicalKey(event.key, direction);
  if (delta === null && key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  if (delta === -1 && at === 0) return words.alreadyFirst(title, column.title);
  if (delta === 1 && at === column.items.length - 1) return words.alreadyLast(title, column.title);
  if (key === 'ArrowLeft' && lane === 0) return words.alreadyFirstColumn(title, column.title);
  if (key === 'ArrowRight' && lane === columns.length - 1) return words.alreadyLastColumn(title, column.title);
  return boardKeyMove(columns, cardId, event, direction) ? null : words.cannotMove(title);
}
/** A caption over consecutive columns ("Leads, not opportunities yet"). */
export interface BoardGroup { label: string; columns: readonly string[] }
/** Splits columns into runs under one caption each. A run outside every group
 * has no label; group is the caption's index, or -1. */
export function boardSegments<C extends { id: string }>(columns: readonly C[], groups: readonly BoardGroup[]): Array<{ group: number; label?: string; columns: C[] }> {
  const segments: Array<{ group: number; label?: string; columns: C[] }> = [];
  for (const column of columns) {
    const group = groups.findIndex(entry => entry.columns.includes(column.id));
    const last = segments.at(-1);
    if (last?.group === group) last.columns.push(column);
    else segments.push(group < 0 ? { group, columns: [column] } : { group, label: groups[group]!.label, columns: [column] });
  }
  return segments;
}
