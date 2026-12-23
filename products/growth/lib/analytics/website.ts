import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { classify, loadChannels } from "@/lib/revenue/channels";
import { websiteResultsIn, type WebsiteResults, type WebsiteScope } from "@/lib/revenue/results";
import { compareRange, periodRange, readCompare, readPeriod, type Compare, type Period, type Range } from "./period";
import { readCounts, readFilters, reachWords, visitBand, visitGroups, CARDS, type Card, type Filter, type VisitFigures } from "./query";
import { HEAD } from "@/lib/brand/head";

/** Every surface asks here, so none disagrees. */

export interface WebsiteQuestion {
  scope: WebsiteScope;
  period: Period;
  compare: Compare;
  filters: Filter[];
}

export function readWebsiteQuestion(scope: WebsiteScope, raw: { period?: unknown; from?: unknown; to?: unknown; days?: unknown; compare?: unknown; filters?: unknown }): WebsiteQuestion | { error: string } {
  const period = readPeriod(raw.period ?? raw.days, raw.from, raw.to);
  if (typeof period === "object" && "error" in period) return period;
  const compare = readCompare(raw.compare);
  if (typeof compare === "object") return compare;
  const filters = readFilters(raw.filters);
  if ("error" in filters) return filters;
  return { scope, period, compare, filters };
}

export interface WebsiteAnswer {
  range: Range;
  compared: Range | null;
  base: WebsiteResults;
  /** A filter is on and every site of the view tells visitors apart. */
  rows: boolean;
  /** Null with no filter. */
  filtered: (VisitFigures & { pageViews: number }) | null;
  before: { visitors: number; visits: number; pageViews: number; bounces: number; seconds: number; pages: number } | null;
  byDay: Array<{ day: string; visits: number; visitors: number; signups: number }>;
  beforeByDay: number[] | null;
  /** Null under a filter: only the period's band is told. */
  viewsByDay: number[] | null;
  /** Null under a filter and for Growth's own pages (no actions). */
  eventsByDay: number[] | null;
  reach: Partial<Record<Card, string>>;
}

const siteIdsOf = (base: WebsiteResults): string[] => (base.scope.kind === "site" ? [base.scope.siteId] : base.scope.kind === "all" ? base.sites.map((s) => s.id) : []);

export async function websiteAnswer(dbx: DbOrTx, q: WebsiteQuestion, now = new Date()): Promise<WebsiteAnswer> {
  const range = periodRange(q.period, now);
  const compared = compareRange(range, q.compare);
  const base = await websiteResultsIn(dbx, q.scope, range, now);
  const ids = siteIdsOf(base);
  const rows = q.filters.length > 0 && base.estimate === "all";
  const reach: Partial<Record<Card, string>> = {};
  if (q.filters.length) for (const card of CARDS) {
    const words = q.scope.kind === "growth" ? `Not filtered: ${HEAD.name}'s own pages count views alone.` : reachWords(card, q.filters, rows);
    if (words) reach[card] = words;
  }
  const channels = rows ? await loadChannels(dbx) : undefined;
  let filtered: WebsiteAnswer["filtered"] = null;
  let byDay = base.byDay.map((d) => ({ ...d }));
  if (rows) {
    const band = await visitBand(dbx, ids, range, q.filters, channels);
    filtered = { ...band, pageViews: band.pages };
    const days = new Map((await visitGroups(dbx, ids, range, q.filters, "day", channels)).map((g) => [g.key, g]));
    byDay = base.byDay.map((d) => ({ day: d.day, visits: days.get(d.day)?.visits ?? 0, visitors: days.get(d.day)?.visitors ?? 0, signups: d.signups }));
  } else if (q.filters.length && q.scope.kind !== "growth" && !reach.band) {
    const v = await filteredCounts(dbx, ids, range, q.filters);
    filtered = { visitors: 0, visits: v.arrivals, bounces: 0, seconds: 0, pages: v.views, pageViews: v.views };
  }
  let before: WebsiteAnswer["before"] = null;
  let beforeByDay: number[] | null = null;
  if (compared) {
    if (rows) {
      const b = await visitBand(dbx, ids, compared, q.filters, channels);
      before = { visitors: b.visitors, visits: b.visits, pageViews: b.pages, bounces: b.bounces, seconds: b.seconds, pages: b.pages };
      const days = new Map((await visitGroups(dbx, ids, compared, q.filters, "day", channels)).map((g) => [g.key, g.visits]));
      beforeByDay = (await websiteResultsIn(dbx, q.scope, compared, now)).byDay.map((d) => days.get(d.day) ?? 0);
    } else {
      const b = await websiteResultsIn(dbx, q.scope, compared, now);
      before = { visitors: b.band.visitors, visits: b.band.visits, pageViews: b.band.pageViews, bounces: b.band.bounces, seconds: b.band.visitSeconds, pages: b.band.visitPages };
      beforeByDay = b.byDay.map((d) => d.visits);
    }
  }
  let viewsByDay: number[] | null = null;
  let eventsByDay: number[] | null = null;
  if (q.scope.kind === "growth") viewsByDay = base.byDay.map((d) => d.visits);
  else if (!q.filters.length) {
    const views = new Map((await readCounts<{ day: string; views: number }>(dbx, "page", ids, range, ["day"], ["views"])).map((r) => [r.day, Number(r.views)]));
    viewsByDay = base.byDay.map((d) => views.get(d.day) ?? 0);
    const events = new Map((await readCounts<{ day: string; events: number }>(dbx, "event", ids, range, ["day"], ["events"])).map((r) => [r.day, Number(r.events)]));
    eventsByDay = base.byDay.map((d) => events.get(d.day) ?? 0);
  }
  return { range, compared, base, rows, filtered, before, byDay, beforeByDay, viewsByDay, eventsByDay, reach };
}

async function filteredCounts(dbx: DbOrTx, ids: readonly string[], range: Range, filters: readonly Filter[]): Promise<{ views: number; arrivals: number }> {
  const page = filters.find((f) => f.facet === "page");
  const device = filters.filter((f) => f.facet === "device" || f.facet === "browser" || f.facet === "os");
  if (device.length) {
    const where = sql.join(
      device.map((f) => {
        const cond = sql`lower(${sql.raw(f.facet)}) IN (SELECT value FROM json_array_elements_text(${JSON.stringify(f.values.map((v) => v.toLowerCase()))}::json))`;
        return f.op === "is_not" || f.op === "not_contains" ? sql`NOT (${cond})` : cond;
      }),
      sql` AND `,
    );
    const [r] = await readCounts<{ views: number; arrivals: number }>(dbx, "device", ids, range, [], ["views", "arrivals"], where);
    return { views: r?.views ?? 0, arrivals: r?.arrivals ?? 0 };
  }
  if (page) {
    const cond = sql`path IN (SELECT value FROM json_array_elements_text(${JSON.stringify(page.values)}::json))`;
    const [r] = await readCounts<{ views: number; arrivals: number }>(dbx, "page", ids, range, [], ["views", "arrivals"], page.op === "is_not" ? sql`NOT (${cond})` : cond);
    return { views: r?.views ?? 0, arrivals: r?.arrivals ?? 0 };
  }
  return { views: 0, arrivals: 0 };
}

export const BREAKDOWNS = ["channel", "source", "medium", "campaign", "content", "term", "referrer", "page", "entry", "exit", "event", "device", "browser", "os", "country", "region", "next_page"] as const;
export type Breakdown = (typeof BREAKDOWNS)[number];

export interface BreakdownRow {
  name: string;
  next?: string;
  visitors: number | null;
  visits: number;
  count: number | null;
  bounceRatePercent: number | null;
  /** Time on page (a page) or visit length (an entry), in seconds. */
  seconds: number | null;
  scrollHalfPercent: number | null;
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

/** `base` handed in, so a page of breakdowns reads it once. */
export async function websiteBreakdown(dbx: DbOrTx, q: WebsiteQuestion, by: Breakdown, limit = 50, now = new Date(), given?: WebsiteResults): Promise<{ rows: BreakdownRow[]; reached: boolean; source: "visit_rows" | "counts" }> {
  const range = periodRange(q.period, now);
  const base = given && given.from === range.from && given.to === range.to && JSON.stringify(given.scope) === JSON.stringify(q.scope) ? given : await websiteResultsIn(dbx, q.scope, range, now);
  const ids = siteIdsOf(base);
  const rows = q.filters.length > 0 && base.estimate === "all";
  const channels = await loadChannels(dbx);
  if (rows) {
    const kind = by === "page" ? "path" : by === "event" ? "action" : by === "next_page" ? "next" : by === "channel" || ["source", "medium", "campaign", "content", "term", "referrer"].includes(by) ? "source" : by;
    const groups = await visitGroups(dbx, ids, range, q.filters, kind as Parameters<typeof visitGroups>[4], channels, 2000);
    let out: BreakdownRow[];
    if (kind === "source") {
      const sums = new Map<string, { visits: number; visitors: number; bounces: number; seconds: number }>();
      for (const g of groups) {
        const s = g.source!;
        const name = by === "channel" ? classify(channels, s).name : (by === "referrer" ? s.referrer : (s as Record<string, string>)[by]) || "(none)";
        const t = sums.get(name) ?? { visits: 0, visitors: 0, bounces: 0, seconds: 0 };
        t.visits += g.visits;
        t.visitors += g.visitors;
        t.bounces += g.bounces;
        t.seconds += g.seconds;
        sums.set(name, t);
      }
      out = [...sums.entries()].map(([name, t]) => ({ name, visitors: t.visitors, visits: t.visits, count: null, bounceRatePercent: pct(t.bounces, t.visits), seconds: t.visits ? Math.round(t.seconds / t.visits) : null, scrollHalfPercent: null }));
    } else {
      out = groups.map((g) => ({ name: g.key || "(none)", ...(g.key2 !== undefined ? { next: g.key2 } : {}), visitors: g.visitors, visits: g.visits, count: null, bounceRatePercent: kind === "entry" ? pct(g.bounces, g.visits) : null, seconds: kind === "entry" && g.visits ? Math.round(g.seconds / g.visits) : null, scrollHalfPercent: null }));
    }
    return { rows: out.sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name)).slice(0, limit), reached: true, source: "visit_rows" };
  }
  const reached = !q.filters.length;
  let out: BreakdownRow[] = [];
  if (by === "channel" || ["source", "medium", "campaign", "content", "term", "referrer"].includes(by)) {
    const src = await readCounts<{ site_id: string; source: string; medium: string; campaign: string; content: string; term: string; referrer_host: string; click_kind: string; visits: number; arrivals: number; visitors: number }>(
      dbx,
      "source",
      ids,
      range,
      ["site_id", "source", "medium", "campaign", "content", "term", "referrer_host", "click_kind"],
      ["visits", "arrivals", "visitors"],
    );
    const counting = new Set(base.sites.filter((s) => !s.viewsOnly).map((s) => s.id));
    const sums = new Map<string, { visits: number; visitors: number }>();
    for (const r of src) {
      const visits = counting.has(r.site_id) ? r.visits : r.arrivals;
      if (!visits && !r.visitors) continue;
      const c = { source: r.source, medium: r.medium, campaign: r.campaign, content: r.content, term: r.term, referrer: r.referrer_host, click: r.click_kind };
      const name = by === "channel" ? classify(channels, c).name : (by === "referrer" ? c.referrer : (c as Record<string, string>)[by]) || "(none)";
      const t = sums.get(name) ?? { visits: 0, visitors: 0 };
      t.visits += visits;
      t.visitors += r.visitors;
      sums.set(name, t);
    }
    out = [...sums.entries()].map(([name, t]) => ({ name, visitors: base.estimate === "none" ? null : t.visitors, visits: t.visits, count: null, bounceRatePercent: null, seconds: null, scrollHalfPercent: null }));
  } else if (by === "page" || by === "entry" || by === "exit") {
    const pages = await readCounts<{ path: string; views: number; arrivals: number; visitors: number; entries: number; entry_bounces: number; entry_seconds: number; exits: number }>(
      dbx,
      "page",
      ids,
      range,
      ["path"],
      ["views", "arrivals", "visitors", "entries", "entry_bounces", "entry_seconds", "exits"],
    );
    const eng = new Map((await readCounts<{ path: string; reports: number; engaged_ms: number; scroll_50: number }>(dbx, "engagement", ids, range, ["path"], ["reports", "engaged_ms", "scroll_50"])).map((e) => [e.path, e]));
    out = pages.map((p) => {
      const e = eng.get(p.path);
      if (by === "entry") return { name: p.path, visitors: null, visits: base.estimate === "none" ? p.arrivals : p.entries, count: null, bounceRatePercent: base.estimate === "none" ? null : pct(p.entry_bounces, p.entries), seconds: p.entries ? Math.round(p.entry_seconds / p.entries) : null, scrollHalfPercent: null };
      if (by === "exit") return { name: p.path, visitors: null, visits: p.exits, count: p.views, bounceRatePercent: null, seconds: null, scrollHalfPercent: null };
      return { name: p.path, visitors: base.estimate === "none" ? null : p.visitors, visits: p.arrivals, count: p.views, bounceRatePercent: null, seconds: e?.reports ? Math.round(e.engaged_ms / e.reports / 1000) : null, scrollHalfPercent: e ? pct(e.scroll_50, e.reports) : null };
    });
    if (by === "page") out.sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  } else if (by === "event") {
    out = (await readCounts<{ name: string; events: number }>(dbx, "event", ids, range, ["name"], ["events"])).map((e) => ({ name: e.name, visitors: null, visits: 0, count: e.events, bounceRatePercent: null, seconds: null, scrollHalfPercent: null }));
    out.sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  } else if (by === "device" || by === "browser" || by === "os") {
    out = (await readCounts<Record<string, string | number>>(dbx, "device", ids, range, [by], ["views", "arrivals"])).map((d) => ({ name: String(d[by]), visitors: null, visits: Number(d.arrivals), count: Number(d.views), bounceRatePercent: null, seconds: null, scrollHalfPercent: null }));
  } else if (by === "country" || by === "region") {
    const placed = base.countries.off ? [] : by === "country" ? base.countries.rows : (base.countries.regions ?? []);
    out = placed.map((c) => ({ name: by === "region" ? `${(c as { region?: string }).region ?? ""}, ${c.country}` : c.country || "(unknown)", visitors: base.estimate === "none" ? null : c.visitors, visits: c.visits, count: c.views, bounceRatePercent: null, seconds: null, scrollHalfPercent: null }));
  } else if (by === "next_page") {
    out = (await readCounts<{ from_path: string; to_path: string; n: number }>(dbx, "flow", ids, range, ["from_path", "to_path"], ["n"])).map((f) => ({ name: f.from_path, next: f.to_path, visitors: null, visits: f.n, count: null, bounceRatePercent: null, seconds: null, scrollHalfPercent: null }));
  }
  if (by !== "page" && by !== "event") out.sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name));
  return { rows: out.slice(0, limit), reached, source: "counts" };
}
