/**
 * The one sequence diff every comparison and merge runs on (Myers): O((N + M) D) steps, D the items added
 * and removed. An unbounded diff can block the app process for seconds on repeated lines, so every diff
 * has a budget of steps, past which the answer is null, and the caller says the comparison is too large
 * (or, for a merge, that the whole doc clashes).
 */

/**
 * Each diagonal tried and each equal pair stepped over. The worst case at this budget measured 40 ms; it
 * diffs texts up to about 1,600 lines apart.
 */
export const DIFF_BUDGET = 4_000_000;

/** Bounds the work that is linear in the items: two versions of a 50,000-line doc. */
export const MAX_ITEMS = 100_000;

/** A run both sides share, or a run where they differ (node-diff3's `diffComm` shape). */
export type Chunk<T> = { common: T[] } | { buffer1: T[]; buffer2: T[] };

/** A three-way merge's region: taken cleanly, or changed on both sides in different ways. */
export type MergeRegion<T> = { ok: T[] } | { conflict: { a: T[]; o: T[]; b: T[] } };

/** Where two sequences differ: `length1` items of the first at `start1` became `length2` of the second at `start2`. */
interface Hunk {
  start1: number;
  length1: number;
  start2: number;
  length2: number;
}

/** The runs `a` and `b` share and the runs where they differ, in order; null past `budget`. */
export function diffComm<T>(a: readonly T[], b: readonly T[], budget = DIFF_BUDGET): Chunk<T>[] | null {
  const found = hunks(a, b, budget);
  if (!found) return null;
  const out: Chunk<T>[] = [];
  let i = 0;
  for (const h of found) {
    if (h.start1 > i) out.push({ common: a.slice(i, h.start1) });
    out.push({ buffer1: a.slice(h.start1, h.start1 + h.length1), buffer2: b.slice(h.start2, h.start2 + h.length2) });
    i = h.start1 + h.length1;
  }
  if (i < a.length) out.push({ common: a.slice(i) });
  return out;
}

/**
 * A change on one side is taken, the same change on both is taken once, and changes on both sides that
 * overlap or touch are a conflict. Null when either side's diff from `o` is past `budget`. The regions are
 * node-diff3's `diff3Merge` (MIT) with `excludeFalseConflicts`, over this diff.
 */
export function diff3Merge<T>(a: readonly T[], o: readonly T[], b: readonly T[], budget = DIFF_BUDGET): MergeRegion<T>[] | null {
  const toA = hunks(o, a, budget);
  const toB = toA && hunks(o, b, budget);
  if (!toA || !toB) return null;
  const sides = { a, b };
  // Sorted by where they start in `o`, `a`'s first at a tie (a stable sort, as node-diff3's).
  const all = [...toA.map((h) => ({ ...h, side: "a" as const })), ...toB.map((h) => ({ ...h, side: "b" as const }))].sort((x, y) => x.start1 - y.start1);

  const out: MergeRegion<T>[] = [];
  let ok: T[] = [];
  let at = 0;
  for (let i = 0; i < all.length; ) {
    // A region: this hunk, and each later one that starts inside it or where it ends (on `o`).
    const first = all[i]!;
    const start = first.start1;
    let end = start + first.length1;
    let j = i + 1;
    for (; j < all.length && all[j]!.start1 <= end; j++) end = Math.max(end, all[j]!.start1 + all[j]!.length1);
    ok.push(...o.slice(at, start));
    if (j === i + 1) ok.push(...sides[first.side].slice(first.start2, first.start2 + first.length2));
    else {
      // Both sides changed it (one side's hunks never touch each other). Each side's span is its own
      // hunks' extent, widened by the stretch of `o` that only the other side's hunks cover.
      const span = (side: "a" | "b") => {
        const own = all.slice(i, j).filter((h) => h.side === side);
        const from = Math.min(...own.map((h) => h.start2)) + start - Math.min(...own.map((h) => h.start1));
        const to = Math.max(...own.map((h) => h.start2 + h.length2)) + end - Math.max(...own.map((h) => h.start1 + h.length1));
        return sides[side].slice(from, to);
      };
      const [inA, inB] = [span("a"), span("b")];
      if (inA.length === inB.length && inA.every((x, k) => x === inB[k])) ok.push(...inA);
      else {
        if (ok.length) out.push({ ok });
        ok = [];
        out.push({ conflict: { a: inA, o: o.slice(start, end), b: inB } });
      }
    }
    at = end;
    i = j;
  }
  ok.push(...o.slice(at));
  if (ok.length) out.push({ ok });
  return out;
}

/** Where `a` and `b` differ, in order, as a shortest edit script finds it; null past `budget` or `MAX_ITEMS`. */
function hunks<T>(a: readonly T[], b: readonly T[], budget: number): Hunk[] | null {
  if (a.length + b.length > MAX_ITEMS) return null;
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
  let tail = 0;
  while (tail < a.length - lo && tail < b.length - lo && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - lo - tail;
  const m = b.length - lo - tail;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [{ start1: lo, length1: n, start2: lo, length2: m }];

  // The items between as small integers, so stepping along a diagonal compares numbers, not strings.
  const ids = new Map<T, number>();
  const id = (item: T) => {
    let k = ids.get(item);
    if (k === undefined) ids.set(item, (k = ids.size));
    return k;
  };
  const A = Int32Array.from(a.slice(lo, lo + n), id);
  const B = Int32Array.from(b.slice(lo, lo + m), id);

  // v[off + k]: how far along `a` the furthest path on diagonal k (x - y) has reached. `trace[d]` is v
  // before step d, over the diagonals step d reads (-d - 1 to d + 1), for walking the path back. The
  // steps before d cost more than d squared, so the budget runs out before d passes its square root.
  const most = Math.min(n + m, Math.floor(Math.sqrt(budget)));
  const off = most + 1;
  const v = new Int32Array(2 * off + 1);
  const trace: Int32Array[] = [];
  let work = 0;
  let steps = -1;
  search: for (let d = 0; d <= most; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    work += 2 * d + 3;
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      const from = x;
      while (x < n && x - k < m && A[x] === B[x - k]) x++;
      work += x - from + 1;
      v[off + k] = x;
      if (x >= n && x - k >= m) {
        steps = d;
        break search;
      }
      if (work > budget) return null;
    }
  }
  if (steps < 0) return null;

  // Walk back from the end: each step d was one removal (along `a`) or one insertion (along `b`).
  const edits: Array<{ x: number; y: number; removed: boolean }> = [];
  let x = n;
  let y = m;
  for (let d = steps; d > 0; d--) {
    const before = trace[d]!;
    const at = (k: number) => before[k + d + 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const px = at(down ? k + 1 : k - 1);
    const py = px - (down ? k + 1 : k - 1);
    edits.push({ x: px, y: py, removed: !down });
    x = px;
    y = py;
  }
  edits.reverse();

  // Edits that follow one another with nothing equal between them are one hunk.
  const out: Hunk[] = [];
  for (const e of edits) {
    const last = out[out.length - 1];
    if (last && last.start1 + last.length1 === lo + e.x && last.start2 + last.length2 === lo + e.y) {
      if (e.removed) last.length1++;
      else last.length2++;
    } else out.push({ start1: lo + e.x, length1: e.removed ? 1 : 0, start2: lo + e.y, length2: e.removed ? 0 : 1 });
  }
  return out;
}
