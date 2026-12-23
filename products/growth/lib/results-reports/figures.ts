import { eq } from "drizzle-orm";
import { shortDate } from "@codefox/shared/format";
import type { DbOrTx } from "@/lib/db/client";
import { savedViews, trackedSites } from "@/lib/db/schema";
import { goalFigures, listGoals } from "@/lib/analytics/goals";
import { countryName } from "@/lib/analytics/geo";
import { viewQuestion, viewReads } from "@/lib/analytics/views";
import { websiteAnswer, websiteBreakdown, type BreakdownRow, type WebsiteQuestion } from "@/lib/analytics/website";
import { revenueCredit, revenueOverview } from "@/lib/revenue/revenue";
import { readScope } from "@/lib/revenue/results";
import type { ReportFigures } from "./mail";
import type { ReportRow } from "./reports";
import type { Period } from "./schedule";

/**
 * A Results mail's figures for one period, worked out once a send for the mail's released shape. Revenue is dropped
 * from every variant a reader may not see. Counts and names only.
 */

const TOP = 5;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export async function reportFigures(dbx: DbOrTx, r: Pick<ReportRow, "siteId" | "viewId" | "sections" | "foldSmall" | "frequency">, period: Period, before: Pick<Period, "from" | "to">, now = new Date()): Promise<ReportFigures> {
  const [view] = r.viewId ? await dbx.select().from(savedViews).where(eq(savedViews.id, r.viewId)) : [];
  const range = { from: period.from, to: period.to };
  const q: WebsiteQuestion = view ? { ...viewQuestion(view), period: range, compare: "none" } : { scope: readScope(r.siteId ?? "all"), period: range, compare: "none", filters: [] };
  const has = (s: string) => r.sections.includes(s);
  const small = (v: number): number | string => (r.foldSmall && v < 5 ? "under 5" : v);
  const rows = (list: readonly BreakdownRow[], label: (x: BreakdownRow) => string = (x) => x.name) => list.slice(0, TOP).map((x) => ({ label: label(x), value: small(x.visitors ?? x.visits) }));
  const [site] = r.siteId ? await dbx.select({ name: trackedSites.name }).from(trackedSites).where(eq(trackedSites.id, r.siteId)) : [];
  const [y0, m0] = period.from.split("-").map(Number) as [number, number];
  // A locked view whose filters no longer read: the mail holds nothing rather than the whole site's figures.
  if (view && !viewReads(view)) return { site: site?.name ?? "your websites", period: r.frequency === "monthly" ? `${MONTHS[m0 - 1]} ${y0}` : `week of ${shortDate(`${period.from}T00:00:00Z`, { timeZone: "UTC" })}`, traffic: null, pages: null, sources: null, countries: null, goals: null, revenue: null };
  const [a, prior] = await Promise.all([websiteAnswer(dbx, q, now), websiteAnswer(dbx, { ...q, period: { from: before.from, to: before.to } }, now)]);
  const band = a.filtered ?? a.base.band;
  const priorBand = prior.filtered ?? prior.base.band;
  const known = a.base.estimate !== "none";
  const [y, m] = period.from.split("-").map(Number) as [number, number];
  const words = r.frequency === "monthly" ? `${MONTHS[m - 1]} ${y}` : `week of ${shortDate(`${period.from}T00:00:00Z`, { timeZone: "UTC" })}`;
  const out: ReportFigures = { site: site?.name ?? "your websites", period: words, traffic: null, pages: null, sources: null, countries: null, goals: null, revenue: null };
  if (has("traffic")) {
    out.traffic = {
      visitors: known ? band.visitors : null,
      visits: band.visits,
      pageViews: band.pageViews,
      bounceRatePercent: known && band.visits ? Math.round((band.bounces / band.visits) * 1000) / 10 : null,
      seconds: known && band.visits ? Math.round((a.filtered ? a.filtered.seconds : a.base.band.visitSeconds) / band.visits) : null,
      visitsChange: priorBand.visits ? Math.round(((band.visits - priorBand.visits) / priorBand.visits) * 100) : null,
    };
  }
  if (has("pages")) out.pages = rows((await websiteBreakdown(dbx, q, "page", TOP, now)).rows);
  if (has("sources")) {
    const [channels, campaigns] = await Promise.all([websiteBreakdown(dbx, q, "channel", TOP, now), websiteBreakdown(dbx, q, "campaign", TOP + 1, now)]);
    out.sources = { channels: rows(channels.rows), campaigns: rows(campaigns.rows.filter((x) => x.name && x.name !== "(none)")) };
  }
  if (has("countries")) out.countries = rows((await websiteBreakdown(dbx, q, "country", TOP, now)).rows, (x) => (x.name ? countryName(x.name) : "Not placed"));
  if (has("goals")) {
    // A mail of one site names that site's goals and the goals of every site, never another site's.
    const site = q.scope.kind === "site" ? q.scope.siteId : null;
    const goals = (await listGoals(dbx)).filter((g) => !site || !g.siteId || g.siteId === site);
    const figures = await Promise.all(goals.map((g) => goalFigures(dbx, g, q, now, a.base)));
    out.goals = goals.map((g, i) => ({ name: g.name, reached: figures[i]!.completions, per100: figures[i]!.per100Visits, value: figures[i]!.value }));
  }
  if (has("revenue")) {
    const span = { from: new Date(`${period.from}T00:00:00Z`), to: new Date(Date.parse(`${period.to}T00:00:00Z`) + 86_400_000), name: words };
    const scope = { period: "last_12_months" as const, span, now };
    const [overview, credit] = await Promise.all([revenueOverview(dbx, scope), revenueCredit(dbx, { ...scope, by: "channel" })]);
    out.revenue = { touched: overview.touched.map((m) => ({ minor: m.minor, currency: m.currency })), byChannel: credit.rows.map((c) => ({ name: c.name, credited: c.credited.map((m) => ({ minor: m.minor, currency: m.currency })) })) };
  }
  return out;
}
