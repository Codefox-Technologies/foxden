/** Long lists drawn a window at a time: the arithmetic behind the virtual
 * List, Transcript and Thread and the PDF viewer's pages, kept free of React
 * and the DOM so every rule here is tested on its own.
 *
 * Offsets are CSS pixels from the top of the first row. `offsets[i]` is the
 * top of row i and `offsets[count]` the end of the last row plus one gap, so
 * row i spans `offsets[i]` to `offsets[i + 1] - gap`. A row that has not been
 * measured yet takes the estimate; measuring it moves every row below.
 *
 * What virtualisation costs, so a product can decide: rows outside the window
 * are not in the document, so the browser's find in page cannot reach them
 * (search through the product instead and scroll to the hit), printing shows
 * only the window, and an assistive technology's own list navigation reaches
 * only what is drawn, which is why every drawn row says its position and the
 * full count (aria-posinset and aria-setsize, or aria-rowindex in a table). */

export interface RowSpan { top: number; height: number }
/** Rows `start` (inclusive) to `end` (exclusive). */
export interface RowRange { start: number; end: number }
/** A run of drawn rows and the spacer height that stands in for the rows before it. */
export interface RowSegment extends RowRange { before: number }
export interface RowPlan { segments: RowSegment[]; after: number }
export interface RowAnchor { index: number; offset: number }
export type VirtualSetting = boolean | number;

/** Below this many rows a list is drawn whole, exactly as it always was. */
export const VIRTUAL_THRESHOLD = 200;

/** `virtual` opts in: true windows a list longer than 200 rows, a number sets
 * that threshold instead, and anything else draws every row. */
export function shouldVirtualise(count: number, virtual: VirtualSetting | undefined): boolean {
  if (virtual === true) return count > VIRTUAL_THRESHOLD;
  return typeof virtual === 'number' && Number.isFinite(virtual) && count > Math.max(0, virtual);
}

/** The smallest index in [0, count) for which `test` holds, else `count`. `test` must be monotonic. */
export function firstIndex(count: number, test: (index: number) => boolean): number {
  let low = 0, high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (test(middle)) high = middle; else low = middle + 1;
  }
  return low;
}

/** Rows meeting the band [from, to) among rows sorted by top that do not
 * overlap. Half-open: a row that only touches an edge of the band is out. */
export function rowsMeeting(rows: readonly RowSpan[], from: number, to: number): RowRange {
  if (!(to > from) || !rows.length) return { start: 0, end: 0 };
  const start = firstIndex(rows.length, i => rows[i]!.top + rows[i]!.height > from);
  const end = firstIndex(rows.length, i => rows[i]!.top >= to);
  return end > start ? { start, end } : { start, end: start };
}

/** Row tops from their sizes. A size that is missing or not a finite, non-negative number counts as zero. */
export function rowOffsets(count: number, size: (index: number) => number, gap = 0): Float64Array {
  const offsets = new Float64Array(Math.max(0, count) + 1);
  const between = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  for (let i = 0; i < count; i++) {
    const value = size(i);
    offsets[i + 1] = offsets[i]! + (Number.isFinite(value) && value > 0 ? value : 0) + between;
  }
  return offsets;
}

/** The height every row takes together, without the gap after the last. */
export function totalHeight(offsets: Float64Array, gap = 0): number {
  const count = offsets.length - 1;
  return count > 0 ? Math.max(0, offsets[count]! - Math.max(0, gap)) : 0;
}

/** Rows meeting the band [from, to), in the offset model. */
export function rowsInView(offsets: Float64Array, gap: number, from: number, to: number): RowRange {
  const count = offsets.length - 1;
  if (!(to > from) || count <= 0) return { start: 0, end: 0 };
  const start = firstIndex(count, i => offsets[i + 1]! - gap > from);
  const end = firstIndex(count, i => offsets[i]! >= to);
  return end > start ? { start, end } : { start, end: start };
}

/** What the first paint draws before anything has been measured: enough
 * estimated rows to fill a tall screen, from the top or, for a conversation
 * that opens at its latest message, from the end. */
export function initialRange(count: number, estimate: number, edge: 'start' | 'end' = 'start', fill = 2400): RowRange {
  const rows = Math.min(Math.max(0, count), Math.max(16, Math.ceil(fill / Math.max(1, estimate))));
  return edge === 'end' ? { start: Math.max(0, count) - rows, end: Math.max(0, count) } : { start: 0, end: rows };
}

/** Merges the window with the rows that must stay drawn (the focused row,
 * the roving tab stop, a conversation's latest message) into ordered runs,
 * and sizes the spacer before each run and after the last.
 *
 * A spacer is a sibling element, so it shifts `:nth-child` by one. With
 * `parity` (the default) a run that would start on the wrong parity draws one
 * more row above it instead, so a striped list keeps its stripes in place. */
export function rowPlan(offsets: Float64Array, gap: number, ranges: readonly RowRange[], { parity = true }: { parity?: boolean } = {}): RowPlan {
  const count = offsets.length - 1;
  const clamped = ranges
    .map(range => ({ start: Math.max(0, Math.min(count, Math.floor(range.start))), end: Math.max(0, Math.min(count, Math.ceil(range.end))) }))
    .filter(range => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  const runs: RowRange[] = [];
  for (const range of clamped) {
    const last = runs.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else runs.push({ ...range });
  }
  if (parity) {
    // `elements` counts what is already in the document, rows and spacers.
    // A mismatch needs a gap of two rows or more, so the extra row never
    // closes the gap: the spacer stays, one row shorter.
    let elements = 0, previousEnd = 0;
    for (const run of runs) {
      if (run.start > previousEnd) {
        if ((elements + 1) % 2 !== run.start % 2) run.start -= 1;
        elements += 1;
      }
      elements += run.end - run.start;
      previousEnd = run.end;
    }
  }
  const spacer = (from: number, to: number) => to > from ? Math.max(0, offsets[to]! - offsets[from]! - gap) : 0;
  const segments = runs.map((run, i) => ({ ...run, before: spacer(i ? runs[i - 1]!.end : 0, run.start) }));
  return { segments, after: spacer(runs.at(-1)?.end ?? 0, count) };
}

/** Every drawn index, in document order. */
export function planIndices(plan: RowPlan): number[] {
  return plan.segments.flatMap(segment => Array.from({ length: segment.end - segment.start }, (_, i) => segment.start + i));
}

/** The row at the top edge of the viewport and how far into it the edge sits.
 * Re-measuring keeps that row where the reader left it. */
export function anchorAt(offsets: Float64Array, gap: number, top: number): RowAnchor | null {
  const count = offsets.length - 1;
  if (count <= 0 || !Number.isFinite(top)) return null;
  const index = Math.min(count - 1, firstIndex(count, i => offsets[i + 1]! - gap > top));
  return { index, offset: top - offsets[index]! };
}

/** Where the viewport's top edge belongs once the rows have new offsets. */
export function anchoredTop(offsets: Float64Array, anchor: RowAnchor): number {
  return (offsets[Math.min(anchor.index, offsets.length - 1)] ?? 0) + anchor.offset;
}

/** The estimate the unmeasured rows take once a first window has been
 * measured: the mean, so the scroll bar stops lying about the length. */
export function settledEstimate(measured: Iterable<number>, fallback: number): number {
  let total = 0, n = 0;
  for (const value of measured) if (Number.isFinite(value) && value > 0) { total += value; n += 1; }
  return n ? Math.round(total / n) : fallback;
}

/** Position attributes for a drawn row, so the full size is still spoken. */
export function rowPosition(index: number, count: number): { 'aria-posinset': number; 'aria-setsize': number } {
  return { 'aria-posinset': index + 1, 'aria-setsize': count };
}
