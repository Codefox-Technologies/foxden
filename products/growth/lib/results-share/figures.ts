import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { savedViews } from "@/lib/db/schema";
import { goalFigures, listGoals } from "@/lib/analytics/goals";
import { countryName } from "@/lib/analytics/geo";
import { viewQuestion, viewReads } from "@/lib/analytics/views";
import { periodRange } from "@/lib/analytics/period";
import { websiteAnswer, websiteBreakdown, type BreakdownRow, type WebsiteQuestion } from "@/lib/analytics/website";
import { revenueCredit, revenueOverview, type Money } from "@/lib/revenue/revenue";
import { readScope } from "@/lib/revenue/results";
import { cachedFigures, type ShareRow } from "./shares";
import { PERIOD_WORDS, SHARE_WORDS, type SharePeriod } from "./words";

/**
 * What a shared link shows, worked out at most once per 5 minutes a share and period. Only counts, shares and the
 * names of pages, channels, campaigns, countries, devices, goals and actions leave here: never a person, an address,
 * a visitor, a deal, a touch, a single visit, a cost, an id, an action's properties, or the share's own name. Rows
 * under 5 visitors read "under 5" only when the share folds them.
 */

type Row = { label: string; value: number | string };

export interface ShareFigures {
  period: SharePeriod;
  from: string;
  to: string;
  traffic: { visitors: number | null; visits: number; pageViews: number; bounceRatePercent: number | null; days: Array<{ day: string; visits: number }>; channels: Row[]; campaigns: Row[] } | null;
  pages: { all: Row[]; entry: Row[]; exit: Row[] } | null;
  places: { countries: Row[]; devices: Row[] } | null;
  goals: { goals: Array<{ name: string; reached: number; per100: number | null }>; actions: Row[] } | null;
  revenue: { touched: Money[]; byChannel: Array<{ name: string; credited: Money[] }>; byCampaign: Array<{ name: string; credited: Money[] }> } | null;
}

const DEVICE_WORDS: Readonly<Record<string, string>> = { desktop: "Computer", phone: "Phone", tablet: "Tablet", other: "Other", "": "Not counted" };
const LIMIT = 20;

export async function shareFigures(dbx: DbOrTx, share: ShareRow, period: SharePeriod, now = new Date()): Promise<ShareFigures> {
  return cachedFigures(`${share.id}|${share.releasedFingerprint}|${period}`, () => work(dbx, share, period, now));
}

async function work(dbx: DbOrTx, share: ShareRow, period: SharePeriod, now: Date): Promise<ShareFigures> {
  const [view] = share.viewId ? await dbx.select().from(savedViews).where(sql`${savedViews.id} = ${share.viewId}`) : [];
  const q: WebsiteQuestion = view ? { ...viewQuestion(view), period, compare: "none" } : { scope: readScope(share.siteId ?? "all"), period, compare: "none", filters: [] };
  const has = (s: string) => share.sections.includes(s);
  const small = (n: number): number | string => (share.foldSmall && n < 5 ? SHARE_WORDS.under : n);
  const listed = (rows: readonly BreakdownRow[], label: (r: BreakdownRow) => string): Row[] => rows.slice(0, LIMIT).map((r) => ({ label: label(r), value: small(r.visitors ?? r.visits) }));
  // A locked view whose filters no longer read: the page shows nothing rather than the whole site's figures.
  if (view && !viewReads(view)) {
    const range = periodRange(q.period, now);
    return { period, from: range.from, to: range.to, traffic: null, pages: null, places: null, goals: null, revenue: null };
  }
  const a = await websiteAnswer(dbx, q, now);
  const out: ShareFigures = { period, from: a.range.from, to: a.range.to, traffic: null, pages: null, places: null, goals: null, revenue: null };
  const known = a.base.estimate !== "none";
  if (has("traffic")) {
    const band = a.filtered ?? a.base.band;
    const [channels, campaigns] = await Promise.all([websiteBreakdown(dbx, q, "channel", LIMIT, now), websiteBreakdown(dbx, q, "campaign", LIMIT, now)]);
    out.traffic = {
      visitors: known ? band.visitors : null,
      visits: band.visits,
      pageViews: band.pageViews,
      bounceRatePercent: known && band.visits ? Math.round((band.bounces / band.visits) * 1000) / 10 : null,
      days: a.byDay.map((d) => ({ day: d.day, visits: d.visits })),
      channels: listed(channels.rows, (r) => r.name),
      campaigns: listed(
        campaigns.rows.filter((r) => r.name && r.name !== "(none)"),
        (r) => r.name,
      ),
    };
  }
  if (has("pages")) {
    const [all, entry, exit] = await Promise.all((["page", "entry", "exit"] as const).map((by) => websiteBreakdown(dbx, q, by, LIMIT, now)));
    out.pages = { all: listed(all!.rows, (r) => r.name), entry: listed(entry!.rows, (r) => r.name), exit: listed(exit!.rows, (r) => r.name) };
  }
  if (has("places")) {
    const [countries, devices] = await Promise.all([websiteBreakdown(dbx, q, "country", LIMIT, now), websiteBreakdown(dbx, q, "device", LIMIT, now)]);
    out.places = { countries: listed(countries.rows, (r) => (r.name ? countryName(r.name) : "Not placed")), devices: listed(devices.rows, (r) => DEVICE_WORDS[r.name] ?? r.name) };
  }
  if (has("goals")) {
    // A link of one site names that site's goals and the goals of every site, never another site's.
    const site = q.scope.kind === "site" ? q.scope.siteId : null;
    const goals = (await listGoals(dbx)).filter((g) => !site || !g.siteId || g.siteId === site);
    const figures = await Promise.all(goals.map((g) => goalFigures(dbx, g, q, now, a.base)));
    const actions = await websiteBreakdown(dbx, q, "event", LIMIT, now);
    out.goals = {
      goals: goals.map((g, i) => ({ name: g.name, reached: figures[i]!.completions, per100: figures[i]!.per100Visits })),
      actions: actions.rows.slice(0, LIMIT).map((r) => ({ label: r.name, value: small(r.count ?? r.visits) })),
    };
  }
  if (has("revenue")) {
    const span = { from: new Date(`${a.range.from}T00:00:00Z`), to: new Date(Date.parse(`${a.range.to}T00:00:00Z`) + 86_400_000), name: PERIOD_WORDS[period] };
    const scope = { period: "last_12_months" as const, span, now };
    const [overview, byChannel, byCampaign] = await Promise.all([revenueOverview(dbx, scope), revenueCredit(dbx, { ...scope, by: "channel" }), revenueCredit(dbx, { ...scope, by: "campaign" })]);
    const money = (m: Money): Money => ({ minor: m.minor, currency: m.currency });
    out.revenue = {
      touched: overview.touched.map(money),
      byChannel: byChannel.rows.slice(0, LIMIT).map((r) => ({ name: r.name, credited: r.credited.map(money) })),
      byCampaign: byCampaign.rows.slice(0, LIMIT).map((r) => ({ name: r.name, credited: r.credited.map(money) })),
    };
  }
  return out;
}
