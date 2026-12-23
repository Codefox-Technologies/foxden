/**
 * Nothing is said until each path has at least 100 people whose window is over. When the 95% interval of the gap
 * holds zero it is "too close to call". It never names a winner and never picks one. Client-safe.
 */

export interface PathSample {
  label: string;
  of: number;
  reached: number;
}

export type Comparison =
  | { kind: "too_few"; sentence: string }
  | {
      kind: "better" | "close";
      /** 0 is path A; null when it is too close to call. */
      better: 0 | 1 | null;
      rates: [number, number];
      gap: number;
      low: number;
      high: number;
      sentence: string;
    };

export const COMPARE_MIN = 100;
const Z95 = 1.959964;

const pct = (r: number): string => `${Math.round(r * 100)}%`;
const pts = (x: number): number => Math.round(x * 100);

export function compareLanes(a: PathSample, b: PathSample, opts: { days: number; min?: number }): Comparison {
  const min = opts.min ?? COMPARE_MIN;
  if (a.of < min || b.of < min) {
    return {
      kind: "too_few",
      sentence: `Too few to call yet: each path needs ${min} people whose ${opts.days} days are over (${a.label} has ${a.of.toLocaleString("en-GB")}, ${b.label} ${b.of.toLocaleString("en-GB")}).`,
    };
  }
  const ra = a.reached / a.of;
  const rb = b.reached / b.of;
  const se = Math.sqrt((ra * (1 - ra)) / a.of + (rb * (1 - rb)) / b.of);
  const diff = ra - rb;
  const lo = diff - Z95 * se;
  const hi = diff + Z95 * se;
  if (lo > 0 || hi < 0) {
    const better: 0 | 1 = diff > 0 ? 0 : 1;
    const win = better === 0 ? a : b;
    const [rw, rl] = better === 0 ? [ra, rb] : [rb, ra];
    const [low, high] = better === 0 ? [pts(lo), pts(hi)] : [pts(-hi), pts(-lo)];
    // The difference of the rates as printed, so the three numbers beside each other agree.
    const gap = pts(rw) - pts(rl);
    return {
      kind: "better",
      better,
      rates: [ra, rb],
      gap,
      low,
      high,
      sentence: `${win.label} did better: ${pct(rw)} against ${pct(rl)}, a gap of ${gap} ${gap === 1 ? "point" : "points"} (likely between ${low} and ${high}).`,
    };
  }
  const gap = pts(ra) - pts(rb);
  return {
    kind: "close",
    better: null,
    rates: [ra, rb],
    gap,
    low: pts(lo),
    high: pts(hi),
    sentence: `Too close to call: ${pct(ra)} against ${pct(rb)}, a gap of ${gap} ${Math.abs(gap) === 1 ? "point" : "points"} (likely between ${pts(lo)} and ${pts(hi)}).`,
  };
}
