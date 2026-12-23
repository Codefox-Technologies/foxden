import { countryName, GEO_CREDIT } from "@/lib/analytics/geo";
import { COMPARES, PERIODS } from "@/lib/analytics/period";
import { FACETS, OPS } from "@/lib/analytics/query";
import type { WebsiteAnswer, WebsiteQuestion } from "@/lib/analytics/website";
import { ESTIMATE_WORDS, SOME_VIEWS_ONLY } from "@/lib/analytics/words";
import { WEBSITE_COPY } from "@/lib/revenue/words";

/** The same reads as the page, so a tool and the page cannot disagree. */

export const QUESTION_PARAMS = {
  period: { type: "string", enum: [...PERIODS], description: "The period: today, 7d, 30d (the default), 90d, 12m (the last 12 months), this_month or last_month" },
  from: { type: "string", description: "Or a period of two days: its first day (2026-11-01); with to, at most 731 days" },
  to: { type: "string", description: "Its last day, as from" },
  compare: { type: "string", enum: [...COMPARES], description: "Compare with the period before (previous) or the same days a year before (year); none by default" },
  filters: {
    type: "array",
    maxItems: 10,
    description:
      "Narrow every figure: each { facet, op, values } (op is, is_not, contains or not_contains; is by default), and key for a prop. " +
      "While every site of the view tells visitors apart, a filter reaches every figure; on a site that counts views only, figures it cannot reach say so in reach.",
    items: {
      type: "object",
      properties: {
        facet: { type: "string", enum: [...FACETS] },
        op: { type: "string", enum: [...OPS] },
        values: { type: "array", items: { type: "string", maxLength: 300 }, minItems: 1, maxItems: 20 },
        key: { type: "string", maxLength: 40, description: "An action property's key (facet prop)" },
      },
      required: ["facet", "values"],
    },
  },
} as const;

const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

export function questionOut(a: WebsiteAnswer, q: WebsiteQuestion) {
  const r = a.base;
  const band = a.filtered ?? { visitors: r.band.visitors, visits: r.band.visits, bounces: r.band.bounces, seconds: r.band.visitSeconds, pages: r.band.visitPages, pageViews: r.band.pageViews };
  const estimate = r.estimate !== "none";
  return {
    site: q.scope.kind === "site" ? q.scope.siteId : q.scope.kind,
    from: a.range.from,
    to: a.range.to,
    filters: q.filters,
    visitors: estimate ? band.visitors : null,
    visits: band.visits,
    page_views: band.pageViews,
    bounce_rate_percent: estimate ? rate(band.bounces, band.visits) : null,
    visit_length_seconds: estimate && band.visits ? Math.round(band.seconds / band.visits) : null,
    signups: a.filtered ? null : r.band.signups,
    signups_per_100_visits: a.filtered ? null : r.band.per100,
    compared: a.compared && a.before
      ? {
          from: a.compared.from,
          to: a.compared.to,
          visitors: estimate ? a.before.visitors : null,
          visits: a.before.visits,
          page_views: a.before.pageViews,
          bounce_rate_percent: estimate ? rate(a.before.bounces, a.before.visits) : null,
          visits_by_day: a.beforeByDay,
        }
      : null,
    by_day: a.byDay,
    ...(a.filtered
      ? {}
      : {
          channels: r.channels,
          campaigns: r.campaigns,
          pages: r.pages.slice(0, 100),
          countries: r.countries.off ? null : { rows: r.countries.rows.map((c) => ({ ...c, country: c.country || null, name: countryName(c.country) })), regions: r.countries.regions, credit: GEO_CREDIT.words },
          remembering: r.remembering,
        }),
    reach: a.reach,
    words: q.scope.kind === "growth" ? WEBSITE_COPY.growthPagesWords : r.estimate === "all" ? ESTIMATE_WORDS : r.estimate === "some" ? `${ESTIMATE_WORDS} ${SOME_VIEWS_ONLY}` : WEBSITE_COPY.words,
  };
}
