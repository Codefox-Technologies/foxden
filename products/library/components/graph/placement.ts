/**
 * Where a name may sit on the map (canvas.ts's placement pass), apart from the renderer so it can be held by a
 * test: never on another name, never on a mark that is not its own, and never touching either, so two names
 * read as two and a name never prints over a page. A name that finds no clear spot is not drawn: the one
 * placed first (the higher ranked) keeps its place.
 */

/** A box in the view's pixels: left, top, right, bottom. */
export type Box = [number, number, number, number];

/** The room kept round a name: closer than this to another name or a mark counts as touching it. */
export const NAME_GAP = 3;

export const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** A box grown by `by` on every side. */
export const grow = (b: Box, by = NAME_GAP): Box => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];

/**
 * The marks drawn on the view (pages, clusters, records), each by its key and its box, bucketed into a grid so a
 * name asks only the marks near it: a frame places a few dozen names among up to fifteen hundred marks.
 */
export class MarkGrid {
  private cells = new Map<string, Array<{ key: string; box: Box }>>();
  constructor(private readonly cell = 48) {}

  add(key: string, box: Box): void {
    const item = { key, box };
    this.each(box, (id) => {
      const list = this.cells.get(id);
      if (list) list.push(item);
      else this.cells.set(id, [item]);
    });
  }

  /** Whether `box` touches a mark other than `own` (the page a name belongs to sits under its own name's edge). */
  hits(box: Box, own?: string): boolean {
    let hit = false;
    this.each(box, (id) => {
      if (hit) return;
      for (const m of this.cells.get(id) ?? []) if (m.key !== own && overlaps(box, m.box)) return void (hit = true);
    });
    return hit;
  }

  private each(box: Box, visit: (id: string) => void): void {
    const c = this.cell;
    for (let x = Math.floor(box[0] / c); x <= Math.floor(box[2] / c); x++) for (let y = Math.floor(box[1] / c); y <= Math.floor(box[3] / c); y++) visit(`${x},${y}`);
  }
}

/** Whether a name's box is clear: inside the view, and touching no name already placed and no mark but its own. */
export function isClear(box: Box, taken: readonly Box[], marks: MarkGrid, fits: (b: Box) => boolean, own?: string): boolean {
  if (!fits(box)) return false;
  const room = grow(box);
  return !taken.some((t) => overlaps(room, t)) && !marks.hits(room, own);
}

/** The first of a name's spots that is clear, or null: then the name is not drawn. */
export function firstClear(spots: readonly Box[], taken: readonly Box[], marks: MarkGrid, fits: (b: Box) => boolean, own?: string): Box | null {
  return spots.find((b) => isClear(b, taken, marks, fits, own)) ?? null;
}
