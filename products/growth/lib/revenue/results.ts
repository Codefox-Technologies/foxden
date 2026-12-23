import { csvLine } from "@codefox/shared/files/csv.ts";
import { and, asc, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { utcStart } from "@/lib/db/utc";
import { daysOf, type Range } from "@/lib/analytics/period";
import { readCounts } from "@/lib/analytics/query";
import { getAnalyticsSettings } from "@/lib/analytics/settings";
import { siteAnswersDays, siteCountryDays, siteVisitorDays, trackedSites } from "@/lib/db/schema";
import type { RegionId } from "@/lib/db/schema/revenue";
import { PAGE_SIGNUP_ROWS } from "@/lib/pages/results";
import { utcDay } from "@/lib/pages/visits";
import { classify, loadChannels } from "./channels";
import { hostsNoSiteLists } from "@/lib/sites/sites";
import { QUIET_DAYS } from "./health";
import { rememberedCounts } from "./visits";

/**
 * Visits are arrivals: a page opened from another site, a link or an address typed in. Sign-ups through a form drawn
 * on the company's own site count for all sites together, since a form's sign-up does not say which site it was on.
 */

export const WEBSITE_DAYS = [7, 30, 90] as const;
export type WebsiteDays = (typeof WEBSITE_DAYS)[number];
export type WebsiteScope = { kind: "all" } | { kind: "site"; siteId: string } | { kind: "growth" };

export interface WebsiteResults {
  scope: WebsiteScope;
  days: number;
  from: string;
  to: string;
  sites: Array<{ id: string; name: string; mode: string; viewsOnly: boolean }>;
  /**
   * Whether visitors are told apart: every site of the scope (`all`), some of them, or none. Visits are then visits,
   * else arrivals.
   */
  estimate: "all" | "some" | "none";
  band: {
    visits: number;
    pageViews: number;
    signups: number;
    per100: number | null;
    /** Zero where no site of the scope tells visitors apart. */
    visitors: number;
    bounces: number;
    visitSeconds: number;
    visitPages: number;
  };
  byDay: Array<{ day: string; visits: number; signups: number; visitors: number }>;
  channels: Array<{ id: string; name: string; visits: number; sources: Array<{ name: string; visits: number }> }>;
  campaigns: Array<{ campaign: string; visits: number }>;
  pages: Array<{ host: string; path: string; views: number; arrivals: number; visitors: number; entries: number; entryBounces: number; entrySeconds: number; exits: number }>;
  /**
   * `off` when no site of the view looks them up; `regions` while one reads them. `''` is a country the file could not
   * place (or no file yet).
   */
  countries: { off: boolean; rows: PlaceFigures[]; regions: Array<PlaceFigures & { region: string }> | null };
  remembering: { yes: number; no: number; byRegion: Array<{ region: RegionId; yes: number; no: number }>; visitors: number; known: number } | null;
  health: { lastHeardAt: Date | null; host: string | null; quiet: boolean; site: string; /** Its hosts no live site on On your site lists. */ missing: string[] } | null;
}

export function readScope(raw: unknown): WebsiteScope {
  if (raw === "growth") return { kind: "growth" };
  if (typeof raw === "string" && /^sit_[A-Za-z0-9]{16}$/.test(raw)) return { kind: "site", siteId: raw };
  return { kind: "all" };
}
export const readDays = (raw: unknown): WebsiteDays => (WEBSITE_DAYS.includes(Number(raw) as WebsiteDays) ? (Number(raw) as WebsiteDays) : 30);

export function periodDays(days: number, now = new Date()): string[] {
  return Array.from({ length: days }, (_, i) => utcDay(new Date(now.getTime() - (days - 1 - i) * 86_400_000)));
}

/**
 * Website's overview and a sign-up goal count by this one rule. A form's own embed and a company's own form count for
 * all sites only.
 */
export function siteSignupWhere({ all, hosts }: { all: boolean; hosts: readonly string[] }): SQL {
  const hostList = `{${hosts.join(",")}}`;
  return sql`(${all} AND s.evidence->>'page' IN ('site', 'embed')
    OR s.evidence->>'page' IN ('script', 'popup') AND s.evidence->>'host' = ANY(${hostList}::text[])
    OR EXISTS (SELECT 1 FROM page_signups ps JOIN pages p ON p.id = ps.page_id JOIN page_domains d ON d.id = p.domain_id
               WHERE ps.signup_id = s.id AND d.host = ANY(${hostList}::text[]))
    OR EXISTS (SELECT 1 FROM post_signups bs JOIN blog b ON b.id = 'blog' JOIN page_domains d ON d.id = b.domain_id
               WHERE bs.signup_id = s.id AND d.host = ANY(${hostList}::text[])))`;
}

const sourceName = (s: { source: string; referrer: string }) => s.source || s.referrer.replace(/^www\./, "") || "direct";
const NO_ESTIMATE = { visitors: 0, entries: 0, entryBounces: 0, entrySeconds: 0, exits: 0 } as const;
export type PlaceFigures = {
  country: string;
  views: number;
  visitors: number;
  visits: number;
};
const byPlace = (a: PlaceFigures, b: PlaceFigures) => b.visitors - a.visitors || b.views - a.views || a.country.localeCompare(b.country);

export async function websiteResults(dbx: DbOrTx, scope: WebsiteScope, days: WebsiteDays, now = new Date()): Promise<WebsiteResults> {
  const all = periodDays(days, now);
  return websiteResultsIn(dbx, scope, { from: all[0]!, to: all.at(-1)! }, now);
}

export async function websiteResultsIn(dbx: DbOrTx, scope: WebsiteScope, range: Range, now = new Date()): Promise<WebsiteResults> {
  const all = daysOf(range);
  const days = all.length;
  const { from, to } = range;
  const sites = await dbx
    .select({ id: trackedSites.id, name: trackedSites.name, mode: trackedSites.mode, viewsOnly: trackedSites.viewsOnly, noCountries: trackedSites.noCountries, regions: trackedSites.regions, hosts: trackedSites.hosts, lastHeardAt: trackedSites.lastHeardAt, lastHeardHost: trackedSites.lastHeardHost, createdAt: trackedSites.createdAt, archivedAt: trackedSites.archivedAt })
    .from(trackedSites)
    .orderBy(asc(trackedSites.createdAt));
  const listed = sites.filter((s) => !s.archivedAt || (scope.kind === "site" && s.id === scope.siteId));
  const set = await loadChannels(dbx);
  const out: WebsiteResults = {
    scope,
    days,
    from,
    to,
    sites: listed.map((s) => ({ id: s.id, name: s.name, mode: s.mode, viewsOnly: s.viewsOnly })),
    estimate: "none",
    band: { visits: 0, pageViews: 0, signups: 0, per100: null, visitors: 0, bounces: 0, visitSeconds: 0, visitPages: 0 },
    byDay: all.map((day) => ({ day, visits: 0, signups: 0, visitors: 0 })),
    channels: [],
    campaigns: [],
    pages: [],
    countries: { off: false, rows: [], regions: null },
    remembering: null,
    health: null,
  };
  const dayRow = new Map(out.byDay.map((d) => [d.day, d]));
  const channelTotals = new Map<string, { id: string; name: string; visits: number; sources: Map<string, number> }>();
  const addChannel = (c: { source: string; medium: string; campaign: string; referrer: string; click: string }, visits: number) => {
    if (!visits) return;
    const ch = classify(set, c);
    const t = channelTotals.get(ch.id) ?? { id: ch.id, name: ch.name, visits: 0, sources: new Map<string, number>() };
    t.visits += visits;
    t.sources.set(sourceName(c), (t.sources.get(sourceName(c)) ?? 0) + visits);
    channelTotals.set(ch.id, t);
  };

  if (scope.kind === "growth") {
    const views = await dbx.execute<{ day: string; source: string; slug: string; host: string | null; views: number }>(sql`
      SELECT v.day::text AS day, v.source, p.slug, d.host, sum(v.views)::int AS views
      FROM page_visits v JOIN pages p ON p.id = v.page_id LEFT JOIN page_domains d ON d.id = p.domain_id
      WHERE v.day BETWEEN ${from}::date AND ${to}::date GROUP BY 1, 2, 3, 4`);
    const pages = new Map<string, WebsiteResults["pages"][number]>();
    for (const v of views) {
      out.band.visits += v.views;
      out.band.pageViews += v.views;
      dayRow.get(v.day)!.visits += v.views;
      const src = v.source === "direct" ? "" : v.source;
      addChannel({ source: src.includes(".") ? "" : src, medium: "", campaign: "", referrer: src.includes(".") ? src : "", click: "" }, v.views);
      const key = `${v.host ?? ""}|${v.slug}`;
      const p = pages.get(key) ?? { host: v.host ?? "", path: v.host ? `/${v.slug}` : `/l/${v.slug}`, views: 0, arrivals: 0, ...NO_ESTIMATE };
      p.views += v.views;
      p.arrivals += v.views;
      pages.set(key, p);
    }
    const blogViews = await dbx.execute<{ day: string; source: string; kind: "post" | "category" | "index"; slug: string | null; host: string | null; views: number }>(sql`
      SELECT v.day::text AS day, v.source,
             CASE WHEN p.id IS NOT NULL THEN 'post' WHEN c.id IS NOT NULL THEN 'category' ELSE 'index' END AS kind,
             coalesce(p.slug, c.slug) AS slug,
             (SELECT d.host FROM blog b JOIN page_domains d ON d.id = b.domain_id WHERE b.id = 'blog') AS host,
             sum(v.views)::int AS views
      FROM blog_visits v LEFT JOIN blog_posts p ON p.id = v.target LEFT JOIN blog_categories c ON c.id = v.target
      WHERE v.day BETWEEN ${from}::date AND ${to}::date GROUP BY 1, 2, 3, 4, 5`);
    for (const v of blogViews) {
      out.band.visits += v.views;
      out.band.pageViews += v.views;
      dayRow.get(v.day)!.visits += v.views;
      const src = v.source === "direct" ? "" : v.source;
      addChannel({ source: src.includes(".") ? "" : src, medium: "", campaign: "", referrer: src.includes(".") ? src : "", click: "" }, v.views);
      const base = v.host ? "" : "/b";
      const path = v.kind === "post" ? `${base}/${v.slug}` : v.kind === "category" ? `${base}/category/${v.slug}` : base || "/";
      const key = `${v.host ?? ""}|blog|${path}`;
      const p = pages.get(key) ?? { host: v.host ?? "", path, views: 0, arrivals: 0, ...NO_ESTIMATE };
      p.views += v.views;
      p.arrivals += v.views;
      pages.set(key, p);
    }
    out.pages = [...pages.values()].sort((a, b) => b.views - a.views || a.path.localeCompare(b.path));
    out.countries.off = (await getAnalyticsSettings(dbx)).pagesNoCountries;
    if (!out.countries.off) {
      const placeRows = await dbx.execute<PlaceFigures>(sql`
        SELECT country, sum(views)::int AS views, sum(visitors)::int AS visitors, 0 AS visits FROM page_country_days
        WHERE day BETWEEN ${from}::date AND ${to}::date GROUP BY country`);
      out.countries.rows = [...placeRows].sort(byPlace);
    }
    // A page's sign-ups include the guide requests made on it, as its own figures count them; a sign-up is never both a
    // page's and a post's.
    const signups = await dbx.execute<{ day: string; n: number }>(sql`
      SELECT (ps.created_at AT TIME ZONE 'UTC')::date::text AS day, count(*)::int AS n
      FROM (SELECT created_at FROM ${PAGE_SIGNUP_ROWS} p UNION ALL SELECT created_at FROM post_signups) ps
      WHERE ps.created_at >= ${utcStart(from)} AND ps.created_at < ${utcStart(to, 1)} GROUP BY 1`);
    for (const s of signups) {
      out.band.signups += s.n;
      dayRow.get(s.day) && (dayRow.get(s.day)!.signups += s.n);
    }
  } else {
    const ids = scope.kind === "site" ? [scope.siteId] : listed.map((s) => s.id);
    // A site that tells visitors apart counts visits as visits; one that counts views only counts its arrivals.
    const counting = sites.filter((s) => ids.includes(s.id) && !s.viewsOnly).map((s) => s.id);
    out.estimate = !counting.length ? "none" : counting.length === ids.length ? "all" : "some";
    if (ids.length) {
      type PageSum = { site_id: string; host: string; path: string; views: number; arrivals: number; visitors: number; entries: number; entry_bounces: number; entry_seconds: number; exits: number };
      const pageRows = await readCounts<PageSum>(dbx, "page", ids, range, ["site_id", "host", "path"], ["views", "arrivals", "visitors", "entries", "entry_bounces", "entry_seconds", "exits"]);
      const viewsOnly = ids.filter((id) => !counting.includes(id));
      for (const r of await readCounts<{ day: string; arrivals: number }>(dbx, "page", viewsOnly, range, ["day"], ["arrivals"])) {
        out.band.visits += r.arrivals;
        dayRow.get(r.day)!.visits += r.arrivals;
      }
      const pages = new Map<string, WebsiteResults["pages"][number]>();
      for (const r of pageRows) {
        out.band.pageViews += r.views;
        const key = `${r.host}|${r.path}`;
        const p = pages.get(key) ?? { host: r.host, path: r.path, views: 0, arrivals: 0, ...NO_ESTIMATE };
        p.views += r.views;
        p.arrivals += r.arrivals;
        p.visitors += r.visitors;
        p.entries += r.entries;
        p.entryBounces += r.entry_bounces;
        p.entrySeconds += r.entry_seconds;
        p.exits += r.exits;
        pages.set(key, p);
      }
      out.pages = [...pages.values()].sort((a, b) => b.views - a.views || a.path.localeCompare(b.path));
      if (counting.length) {
        const visitorRows = await dbx
          .select({ day: siteVisitorDays.day, visitors: siteVisitorDays.visitors, visits: siteVisitorDays.visits, bounces: siteVisitorDays.bounces, seconds: siteVisitorDays.visitSeconds, pages: siteVisitorDays.pages })
          .from(siteVisitorDays)
          .where(and(inArray(siteVisitorDays.siteId, counting), gte(siteVisitorDays.day, from), lte(siteVisitorDays.day, to)));
        for (const r of visitorRows) {
          out.band.visitors += r.visitors;
          out.band.visits += r.visits;
          out.band.bounces += r.bounces;
          out.band.visitSeconds += Number(r.seconds);
          out.band.visitPages += r.pages;
          dayRow.get(r.day)!.visits += r.visits;
          dayRow.get(r.day)!.visitors += r.visitors;
        }
      }
      const placed = sites.filter((s) => ids.includes(s.id) && !s.noCountries).map((s) => s.id);
      out.countries.off = !placed.length;
      if (placed.length) {
        const placeRows = await dbx
          .select({ country: siteCountryDays.country, region: siteCountryDays.region, views: sql<number>`sum(${siteCountryDays.views})::int`, visitors: sql<number>`sum(${siteCountryDays.visitors})::int`, visits: sql<number>`sum(${siteCountryDays.visits})::int` })
          .from(siteCountryDays)
          .where(and(inArray(siteCountryDays.siteId, placed), gte(siteCountryDays.day, from), lte(siteCountryDays.day, to)))
          .groupBy(siteCountryDays.country, siteCountryDays.region);
        const byCountry = new Map<string, PlaceFigures>();
        for (const r of placeRows) {
          const c = byCountry.get(r.country) ?? { country: r.country, views: 0, visitors: 0, visits: 0 };
          c.views += r.views;
          c.visitors += r.visitors;
          c.visits += r.visits;
          byCountry.set(r.country, c);
        }
        out.countries.rows = [...byCountry.values()].sort(byPlace);
        if (sites.some((s) => placed.includes(s.id) && s.regions)) out.countries.regions = placeRows.filter((r) => r.region).sort(byPlace);
      }
      type SourceSum = { site_id: string; source: string; medium: string; campaign: string; referrer_host: string; click_kind: string; visits: number; arrivals: number };
      const srcRows = (
        await readCounts<SourceSum>(dbx, "source", ids, range, ["site_id", "source", "medium", "campaign", "referrer_host", "click_kind"], ["visits", "arrivals"])
      ).map((r) => ({ source: r.source, medium: r.medium, campaign: r.campaign, referrer: r.referrer_host, click: r.click_kind, arrivals: counting.includes(r.site_id) ? r.visits : r.arrivals }));
      const campaigns = new Map<string, number>();
      for (const r of srcRows) {
        addChannel(r, r.arrivals);
        if (r.campaign) campaigns.set(r.campaign, (campaigns.get(r.campaign) ?? 0) + r.arrivals);
      }
      out.campaigns = [...campaigns.entries()].map(([campaign, visits]) => ({ campaign, visits })).sort((a, b) => b.visits - a.visits || a.campaign.localeCompare(b.campaign));
      // Visits of the period with no source row at all (arrivals the source cap folded) are Direct's: the band and the
      // channels agree.
      const classed = [...channelTotals.values()].reduce((a, c) => a + c.visits, 0);
      if (out.band.visits > classed) addChannel({ source: "", medium: "", campaign: "", referrer: "", click: "" }, out.band.visits - classed);
      const chosen = scope.kind === "site" ? sites.filter((s) => s.id === scope.siteId) : listed;
      const hosts = chosen.flatMap((s) => s.hosts);
      const signups = await dbx.execute<{ day: string; n: number }>(sql`
        SELECT (s.created_at AT TIME ZONE 'UTC')::date::text AS day, count(*)::int AS n FROM form_signups s
        WHERE s.created_at >= ${utcStart(from)} AND s.created_at < ${utcStart(to, 1)} AND ${siteSignupWhere({ all: scope.kind === "all", hosts })}
        GROUP BY 1`);
      for (const s of signups) {
        out.band.signups += s.n;
        dayRow.get(s.day) && (dayRow.get(s.day)!.signups += s.n);
      }
      if (chosen.some((s) => s.mode === "remember")) {
        const answers = await dbx
          .select({ region: siteAnswersDays.region, yes: sql<number>`sum(${siteAnswersDays.yes})::int`, no: sql<number>`sum(${siteAnswersDays.no})::int` })
          .from(siteAnswersDays)
          .where(and(inArray(siteAnswersDays.siteId, chosen.map((s) => s.id)), gte(siteAnswersDays.day, from), lte(siteAnswersDays.day, to)))
          .groupBy(siteAnswersDays.region);
        const seen = await rememberedCounts(dbx, chosen.map((s) => s.id), new Date(`${from}T00:00:00Z`));
        out.remembering = { yes: answers.reduce((a, r) => a + r.yes, 0), no: answers.reduce((a, r) => a + r.no, 0), byRegion: answers.sort((a, b) => a.region.localeCompare(b.region)), ...seen };
      }
      const healthOf = scope.kind === "site" ? sites.find((s) => s.id === scope.siteId) : listed.filter((s) => s.mode !== "off").sort((a, b) => (b.lastHeardAt?.getTime() ?? 0) - (a.lastHeardAt?.getTime() ?? 0))[0];
      if (healthOf && healthOf.mode !== "off") {
        const since = healthOf.lastHeardAt ?? healthOf.createdAt;
        out.health = { lastHeardAt: healthOf.lastHeardAt, host: healthOf.lastHeardHost ?? healthOf.hosts[0] ?? null, quiet: now.getTime() - since.getTime() > QUIET_DAYS * 86_400_000, site: healthOf.id, missing: await hostsNoSiteLists(dbx, healthOf.hosts) };
      }
    }
  }
  out.channels = [...channelTotals.values()]
    .map((c) => ({ id: c.id, name: c.name, visits: c.visits, sources: [...c.sources.entries()].map(([name, visits]) => ({ name, visits })).sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name)) }))
    .sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name));
  out.band.per100 = out.band.visits ? Math.round((out.band.signups / out.band.visits) * 1000) / 10 : null;
  return out;
}

export function websiteCsv(r: WebsiteResults): string {
  const lines = [csvLine(["Host", "Path", "Page views", "Visits (arrivals)"])];
  for (const p of r.pages) lines.push(csvLine([p.host, p.path, p.views, p.arrivals]));
  lines.push(csvLine(["", "Total", r.band.pageViews, r.band.visits]));
  return `${lines.join("\n")}\n`;
}
