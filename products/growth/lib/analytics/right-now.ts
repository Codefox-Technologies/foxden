/**
 * Filled once the flush's write has committed. On `globalThis`, so the proxy, which flushes, and the app, which
 * reads, share it; lost on a restart. "Visitors now" is distinct day numbers, never a code. A views-only site has
 * none.
 */

export const RIGHT_NOW = { minutes: 30, visitorMinutes: 5, keys: 200 } as const;
const MINUTE = 60_000;

export interface RightNowPage {
  site: string;
  at: number;
  path: string;
  /** Null for a later page. */
  source: string | null;
  country: string | null;
  /** Null where no code was made. */
  dayNumber: number | null;
}

interface Bucket {
  minute: number;
  views: number;
  pages: Map<string, number>;
  sources: Map<string, number>;
  countries: Map<string, number>;
  visitors: Set<number> | null;
}
interface RightNowState {
  sites: Map<string, Bucket[]>;
}
const STATE: RightNowState = ((globalThis as { __growthRightNow?: RightNowState }).__growthRightNow ??= { sites: new Map() });

const bump = (m: Map<string, number>, k: string) => {
  const key = m.has(k) || m.size < RIGHT_NOW.keys ? k : "other";
  m.set(key, (m.get(key) ?? 0) + 1);
};

export function recordRightNow(pages: readonly RightNowPage[], now = Date.now()): void {
  const newest = Math.floor(now / MINUTE);
  for (const p of pages) {
    const minute = Math.floor(p.at / MINUTE);
    if (newest - minute >= RIGHT_NOW.minutes) continue;
    let list = STATE.sites.get(p.site);
    if (!list) STATE.sites.set(p.site, (list = []));
    let b = list.find((x) => x.minute === minute);
    if (!b) {
      list.push((b = { minute, views: 0, pages: new Map(), sources: new Map(), countries: new Map(), visitors: new Set() }));
      list.sort((x, y) => x.minute - y.minute);
    }
    b.views += 1;
    bump(b.pages, p.path);
    if (p.source !== null) bump(b.sources, p.source);
    if (p.country) bump(b.countries, p.country);
    if (p.dayNumber !== null && b.visitors) b.visitors.add(p.dayNumber);
  }
  for (const [site, list] of STATE.sites) {
    const kept = list.filter((b) => newest - b.minute < RIGHT_NOW.minutes);
    for (const b of kept) if (newest - b.minute >= RIGHT_NOW.visitorMinutes) b.visitors = null;
    if (kept.length) STATE.sites.set(site, kept);
    else STATE.sites.delete(site);
  }
}

export interface RightNow {
  visitors: number;
  views: number;
  minutes: number[];
  pages: Array<{ name: string; views: number }>;
  sources: Array<{ name: string; views: number }>;
  countries: Array<{ name: string; views: number }>;
}

const top = (buckets: Bucket[], pick: (b: Bucket) => Map<string, number>) => {
  const sum = new Map<string, number>();
  for (const b of buckets) for (const [k, n] of pick(b)) sum.set(k, (sum.get(k) ?? 0) + n);
  return [...sum.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name, views]) => ({ name, views }));
};

export function rightNow(site: string, now = Date.now()): RightNow {
  const newest = Math.floor(now / MINUTE);
  const buckets = (STATE.sites.get(site) ?? []).filter((b) => newest - b.minute < RIGHT_NOW.minutes && b.minute <= newest);
  const visitors = new Set<number>();
  for (const b of buckets) if (newest - b.minute < RIGHT_NOW.visitorMinutes) for (const n of b.visitors ?? []) visitors.add(n);
  const minutes = Array.from({ length: RIGHT_NOW.minutes }, (_, i) => buckets.find((b) => b.minute === newest - RIGHT_NOW.minutes + 1 + i)?.views ?? 0);
  return {
    visitors: visitors.size,
    views: buckets.reduce((a, b) => a + b.views, 0),
    minutes,
    pages: top(buckets, (b) => b.pages),
    sources: top(buckets, (b) => b.sources),
    countries: top(buckets, (b) => b.countries),
  };
}

export function forgetRightNow(): void {
  STATE.sites.clear();
}
