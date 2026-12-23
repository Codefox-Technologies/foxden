import { countryName, GEO_CREDIT } from "@/lib/analytics/geo";
import { ESTIMATE_WORDS, SOME_VIEWS_ONLY } from "@/lib/analytics/words";
import { getDb } from "@/lib/db/client";
import { readDays, readScope, websiteResults, WEBSITE_DAYS } from "@/lib/revenue/results";
import { WEBSITE_COPY } from "@/lib/revenue/words";
import { HEAD } from "@/lib/brand/head";
import { readWebsiteQuestion, websiteAnswer } from "@/lib/analytics/website";
import { QUESTION_PARAMS, questionOut } from "./analytics-question";
import { answer, READ, refuse, type Tool } from "./kit";

/** The same functions Results' pages run, so a tool, a page and an export cannot disagree. */

const getWebsiteResultsTool: Tool = {
  def: {
    name: "get_website_results",
    title: "Site visits: how many people visited",
    description:
      "How many people visited the company's own site, and where they came from, as Results, Website shows it: visitors (a daily estimate), " +
      "visits, bounce rate, visit length, page views, sign-ups " +
      "and sign-ups per 100 visits, by UTC day; visits by channel and source, by campaign tag, the pages by views, and countries; for a " +
      `site (site_id from list_tracked_sites), every site together (all, the default) or ${HEAD.name}'s own pages (growth), over ` +
      "7, 30 or 90 days, or any period (period, or from and to), compared with the period before or a year before, and under filters " +
      "(a page, a source, a country, a device and more; get_website_breakdown breaks it down). words says what the figures count. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        site: { type: "string", description: `all (the default), growth for ${HEAD.name}'s own pages, or a site_id` },
        days: { type: "integer", enum: [...WEBSITE_DAYS], description: "The period, ending today: 7, 30 (the default) or 90 UTC days" },
        ...QUESTION_PARAMS,
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const scope = readScope(args.site);
    const asked = args.period !== undefined || args.from !== undefined || args.to !== undefined || args.compare !== undefined || args.filters !== undefined;
    if (asked) {
      const q = readWebsiteQuestion(scope, { period: args.period ?? args.days, from: args.from, to: args.to, compare: args.compare, filters: args.filters });
      if ("error" in q) return refuse(q.error);
      return answer(questionOut(await websiteAnswer(getDb(), q), q));
    }
    const r = await websiteResults(getDb(), scope, readDays(args.days));
    return answer({
      site: scope.kind === "site" ? scope.siteId : scope.kind,
      days: r.days,
      from: r.from,
      to: r.to,
      visits: r.band.visits,
      page_views: r.band.pageViews,
      signups: r.band.signups,
      signups_per_100_visits: r.band.per100,
      // Null where no site of the view tells visitors apart.
      visitors: r.estimate === "none" ? null : r.band.visitors,
      bounce_rate_percent: r.estimate === "none" || !r.band.visits ? null : Math.round((r.band.bounces / r.band.visits) * 1000) / 10,
      visit_length_seconds: r.estimate === "none" || !r.band.visits ? null : Math.round(r.band.visitSeconds / r.band.visits),
      by_day: r.byDay,
      channels: r.channels,
      campaigns: r.campaigns,
      pages: r.pages,
      countries: r.countries.off ? null : { rows: r.countries.rows.map((c) => ({ ...c, country: c.country || null, name: countryName(c.country) })), regions: r.countries.regions, credit: GEO_CREDIT.words },
      remembering: r.remembering,
      last_heard: r.health ? { at: r.health.lastHeardAt?.toISOString() ?? null, host: r.health.host, quiet: r.health.quiet } : null,
      words: scope.kind === "growth" ? WEBSITE_COPY.growthPagesWords : r.estimate === "all" ? ESTIMATE_WORDS : r.estimate === "some" ? `${ESTIMATE_WORDS} ${SOME_VIEWS_ONLY}` : WEBSITE_COPY.words,
    });
  },
};

export const revenueResultTools: readonly Tool[] = [getWebsiteResultsTool];
