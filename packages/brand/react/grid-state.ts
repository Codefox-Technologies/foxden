/** A zero-based location in a grid of editable cells. */
export type GridCell = { row: number; col: number };

/** A null result leaves the event with the editor. The caller owns focus and fetching more rows. */
export function cellAfterKey(
  cell: GridCell,
  event: { key: string; metaKey?: boolean; ctrlKey?: boolean },
  size: { rows: number; cols: number; page: number },
): GridCell | null {
  if (size.rows < 1 || size.cols < 1) return null;
  let { row, col } = cell;
  const edge = event.ctrlKey || event.metaKey;
  switch (event.key) {
    case "ArrowUp": row--; break;
    case "ArrowDown": row++; break;
    case "ArrowLeft": col--; break;
    case "ArrowRight": col++; break;
    case "PageDown": row += size.page; break;
    case "PageUp": row -= size.page; break;
    case "Home":
      col = 0;
      if (edge) row = 0;
      break;
    case "End":
      col = size.cols - 1;
      if (edge) row = size.rows - 1;
      break;
    default: return null;
  }
  return { row: Math.min(size.rows - 1, Math.max(0, row)), col: Math.min(size.cols - 1, Math.max(0, col)) };
}

/** A listbox may wrap its options into rows. Keep horizontal keys for the search input while typing. */
export function optionAfterKey(
  index: number,
  key: string,
  { count, columns, typing }: { count: number; columns: number; typing: boolean },
): number | null {
  if (!count) return null;
  if (key === "ArrowUp") return Math.max(0, index - columns);
  if (key === "ArrowDown") return Math.min(count - 1, index + columns);
  if (typing) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (columns > 1 && key === "ArrowRight") return Math.min(count - 1, index + 1);
  if (columns > 1 && key === "ArrowLeft") return Math.max(0, index - 1);
  return null;
}

/** Use the same viewport coordinates for both a schedule's drag preview and its drop. Gaps are not targets. */
export function slotAtPointer<T>(slots: Iterable<T>, clientX: number, bounds: (slot: T) => { left: number; right: number }): T | null {
  for (const slot of slots) {
    const { left, right } = bounds(slot);
    if (clientX >= left && clientX < right) return slot;
  }
  return null;
}
