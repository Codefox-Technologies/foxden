/**
 * Folding a room's raw visit rows into totals (design §11.5), ported unchanged from the
 * old data room's `aggregate()` and `readerState()` (`tools/data-room/lib/track.mjs`), so its numbers and
 * Library's compare. The owner's heat views are drawn from this and nothing else
 * (./activity.ts), so what they show is exactly what the rows hold.
 */
import { REACHED_SECONDS } from "./track";

/** One visit's time on one item: `visit_items` joined to its visit's invitee. */
export interface ItemRow {
  invitee_id: string;
  item: string;
  seconds: number;
  max_depth: number;
  last_at: number;
}

/** One visit's time on one part of an item: `visit_pages` joined to its visit's invitee. */
export interface PartRow {
  invitee_id: string;
  item: string;
  part: string;
  seconds: number;
}

export interface Totals {
  seconds: number;
  depth: number;
  lastAt: number;
  parts: Record<string, number>;
  /** Parts read for at least REACHED_SECONDS. */
  reached: number;
}

/** Visits summed into per-person, per-item and per-part totals. */
export function aggregate(rows: readonly ItemRow[], partRows: readonly PartRow[]): Map<string, Map<string, Totals>> {
  const out = new Map<string, Map<string, Totals>>();
  const cell = (inv: string, item: string): Totals => {
    let m = out.get(inv);
    if (!m) out.set(inv, (m = new Map()));
    let c = m.get(item);
    if (!c) m.set(item, (c = { seconds: 0, depth: 0, lastAt: 0, parts: {}, reached: 0 }));
    return c;
  };
  for (const r of rows) {
    const c = cell(r.invitee_id, r.item);
    c.seconds += Number(r.seconds);
    c.depth = Math.max(c.depth, Number(r.max_depth));
    c.lastAt = Math.max(c.lastAt, Number(r.last_at));
  }
  for (const r of partRows) {
    const c = cell(r.invitee_id, r.item);
    c.parts[r.part] = (c.parts[r.part] ?? 0) + Number(r.seconds);
  }
  for (const items of out.values()) {
    for (const c of items.values()) c.reached = Object.values(c.parts).filter((s) => s >= REACHED_SECONDS).length;
  }
  return out;
}

/** Words a minute, the old room's estimate of how long a doc takes to read. */
export const WPM = 220;
export const readMinutes = (words: number) => Math.max(1, Math.round(words / WPM));

export type ReaderState = { state: "new" } | { state: "read" } | { state: "continued"; depth: number };

/** What a reader's own list of items says about one of them: new, read, or how far they got. */
export function readerState(totals: Pick<Totals, "seconds" | "depth"> | undefined, item: { readMinutes?: number | null }): ReaderState {
  if (!totals) return { state: "new" };
  const enough = item.readMinutes ? totals.seconds >= item.readMinutes * 60 * 0.6 : false;
  if (totals.depth >= 0.9 || enough) return { state: "read" };
  return { state: "continued", depth: Math.round(totals.depth * 100) };
}
