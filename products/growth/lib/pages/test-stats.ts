/**
 * Each interval is taken at 1 - 0.05 / k for a test of k variants (Bonferroni), so all of them together hold with at
 * least 95% confidence: pessimistic on purpose. Findings, never verdicts: the sentence never says "winner". A clear
 * leader becomes the page by itself while the test's switch is on, so `TEST_CLEAR` also asks for enough sign-ups and
 * views.
 */

export const TEST_CLEAR = { confidence: 0.95, leaderSignups: 20, views: 100 } as const;

/** ln Γ(x), Lanczos (g = 7, n = 9), accurate to about 15 digits for x > 0. */
function logGamma(x: number): number {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let a = c[0]!;
  const t = z + 7.5;
  for (let i = 1; i < 9; i++) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** The continued fraction of the incomplete beta function (modified Lentz). */
function betaFraction(x: number, a: number, b: number): number {
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < 1e-14) break;
  }
  return h;
}

/** The regularised incomplete beta function I_x(a, b). */
export function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaFraction(x, a, b)) / a : 1 - (front * betaFraction(1 - x, b, a)) / b;
}

/** The x where I_x(a, b) = p, by bisection: slow, exact enough, and never wrong-footed by a steep tail. */
export function betaQuantile(p: number, a: number, b: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (betaCdf(mid, a, b) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The exact (Clopper-Pearson) interval of a rate of `x` in `n` at `confidence`, as proportions; [0, 1] with no trials. */
export function exactInterval(rawX: number, n: number, confidence = 0.95): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  // More sign-ups than views can happen (a form posted without a view): held to all of them, never NaN.
  const x = Math.min(Math.max(rawX, 0), n);
  const tail = (1 - confidence) / 2;
  return { low: x <= 0 ? 0 : betaQuantile(tail, x, n - x + 1), high: x >= n ? 1 : betaQuantile(1 - tail, x + 1, n - x) };
}

export interface VariantCount {
  letter: string;
  views: number;
  signups: number;
}

export interface TestFinding {
  /** The variant with the most sign-ups per 100 views, or null with nothing to compare yet. */
  leader: string | null;
  gap: number | null;
  /** The interval of that gap at 95% (per 100 views, one decimal): `low` above zero means the leader is ahead. */
  low: number | null;
  high: number | null;
  clear: boolean;
  sentence: string;
}

const one = (n: number) => Math.round(n * 10) / 10;
const per100 = (c: VariantCount) => (c.views > 0 ? (c.signups / c.views) * 100 : 0);
const fmt = (n: number) => one(Math.abs(n)).toFixed(1).replace(/\.0$/, "");

export function testFinding(counts: readonly VariantCount[]): TestFinding {
  const k = Math.max(counts.length, 2);
  const confidence = 1 - (1 - TEST_CLEAR.confidence) / k;
  const viewed = counts.filter((c) => c.views > 0);
  if (viewed.length < 2) return { leader: null, gap: null, low: null, high: null, clear: false, sentence: "Nothing to compare yet: each variant needs views first." };
  const ranked = [...counts].sort((a, b) => per100(b) - per100(a) || b.views - a.views);
  const lead = ranked[0]!;
  const intervals = new Map(counts.map((c) => [c.letter, exactInterval(c.signups, c.views, confidence)]));
  const gapTo = (other: VariantCount) => {
    const L = intervals.get(lead.letter)!;
    const O = intervals.get(other.letter)!;
    return { low: (L.low - O.high) * 100, high: (L.high - O.low) * 100 };
  };
  const runner = ranked[1]!;
  const gap = per100(lead) - per100(runner);
  const bounds = gapTo(runner);
  const aheadOfAll = ranked.slice(1).every((o) => gapTo(o).low > 0);
  const enough = lead.signups >= TEST_CLEAR.leaderSignups && counts.every((c) => c.views >= TEST_CLEAR.views);
  const clear = aheadOfAll && enough;
  if (lead.signups === 0) return { leader: null, gap: 0, low: one(bounds.low), high: one(bounds.high), clear: false, sentence: "No sign-ups on any variant yet: nothing to compare." };
  if (gap === 0) {
    return { leader: null, gap: 0, low: one(bounds.low), high: one(bounds.high), clear: false, sentence: `${lead.letter} and ${runner.letter} are level at ${fmt(per100(lead))} sign-ups per 100 views.` };
  }
  const leads = `${lead.letter} leads by ${fmt(gap)} sign-ups per 100 views.`;
  let rest: string;
  if (bounds.low > 0)
    rest = `With 95% confidence the true gap is between ${fmt(bounds.low)} and ${fmt(bounds.high)}${enough ? "" : `, though it has had too few ${lead.signups < TEST_CLEAR.leaderSignups ? "sign-ups" : "views"} to call yet`}.`;
  else
    rest = `With 95% confidence the true gap is anywhere from ${runner.letter} ahead by ${fmt(bounds.low)} to ${lead.letter} ahead by ${fmt(bounds.high)}: at numbers this small, luck could still explain all of it.`;
  return { leader: lead.letter, gap: one(gap), low: one(bounds.low), high: one(bounds.high), clear, sentence: `${leads} ${rest}` };
}
