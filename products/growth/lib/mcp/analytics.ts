import { isRefused } from "@/lib/access/manage";
import { countryName, GEO_CREDIT } from "@/lib/analytics/geo";
import { addResultsNote, removeResultsNote } from "@/lib/analytics/notes";
import { rightNow } from "@/lib/analytics/right-now";
import { BREAKDOWNS, readWebsiteQuestion, websiteBreakdown, type Breakdown } from "@/lib/analytics/website";
import { ANALYTICS_REFUSE, RIGHT_NOW_WORDS } from "@/lib/analytics/words";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { readScope } from "@/lib/revenue/results";
import { getTrackedSite } from "@/lib/revenue/sites";
import { analyticsGoalTools } from "./analytics-goals";
import { analyticsReportTools } from "./analytics-reports";
import { analyticsShareTools } from "./analytics-shares";
import { QUESTION_PARAMS } from "./analytics-question";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

const SITE = { type: "string", description: `all (the default), growth for ${HEAD.name}'s own pages, or a site_id from list_tracked_sites` } as const;

const getWebsiteBreakdownTool: Tool = {
  def: {
    name: "get_website_breakdown",
    title: "Break the website's figures down",
    description:
      "One breakdown of Results, Website: by channel, source, medium, campaign, content, term or referrer (where visits came from), by page " +
      "(views, visitors, time on page, scroll), entry or exit page, action, device, browser, system, country, region, or next_page " +
      "(which page followed which), over a period and under filters, as get_website_results takes them. source says whether the visit rows " +
      "(every filter reaching) or the anonymous counts answered; reached is false where a filter could not reach this breakdown. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        site: SITE,
        by: { type: "string", enum: [...BREAKDOWNS], description: "What to break the figures down by" },
        ...QUESTION_PARAMS,
        limit: { type: "integer", minimum: 1, maximum: 200, description: "At most this many rows (50)" },
      },
      required: ["by"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const by = String(args.by);
    if (!(BREAKDOWNS as readonly string[]).includes(by)) return refuse(`by is one of ${BREAKDOWNS.join(", ")}.`);
    const q = readWebsiteQuestion(readScope(args.site), { period: args.period, from: args.from, to: args.to, filters: args.filters });
    if ("error" in q) return refuse(q.error);
    const limit = Math.min(200, Math.max(1, Number(args.limit) || 50));
    const b = await websiteBreakdown(getDb(), q, by as Breakdown, limit);
    return answer({
      by,
      source: b.source,
      reached: b.reached,
      rows: b.rows.map((r) => ({
        name: by === "country" ? countryName(r.name) : r.name,
        ...(by === "country" ? { country: r.name } : {}),
        ...(r.next !== undefined ? { next: r.next } : {}),
        visitors: r.visitors,
        visits: r.visits,
        count: r.count,
        bounce_rate_percent: r.bounceRatePercent,
        seconds: r.seconds,
        scroll_past_half_percent: r.scrollHalfPercent,
      })),
      ...(by === "country" || by === "region" ? { credit: GEO_CREDIT.words } : {}),
    });
  },
};

const getRightNowTool: Tool = {
  def: {
    name: "get_right_now",
    title: "Who is on the website right now",
    description:
      "Right now on one tracked site, as this server counted it: visitors with a page in the last 5 minutes (none for a site that counts views " +
      "only), page views in the last 30 minutes and by minute, and the top pages, sources and countries of those minutes. Lost on a restart. " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { site_id: { type: "string", description: "The site, from list_tracked_sites" } }, required: ["site_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const view = await getTrackedSite(getDb(), String(args.site_id ?? ""));
    if (!view) return refuse(ANALYTICS_REFUSE.noSite(String(args.site_id ?? "")));
    const r = rightNow(view.site.id);
    return answer({ site_id: view.site.id, visitors_now: view.site.viewsOnly ? null : r.visitors, page_views_30_minutes: r.views, by_minute: r.minutes, pages: r.pages, sources: r.sources, countries: r.countries, words: RIGHT_NOW_WORDS.line });
  },
};

const addResultsNoteTool: Tool = {
  def: {
    name: "add_results_note",
    title: "Add a note to the website's chart",
    description:
      "Add a note under Results, Website's chart on a day (at most 140 characters, such as New price book live), for one site (site_id) or all. " +
      `Anyone who can use ${HEAD.name} may. Returns the note.`,
    inputSchema: {
      type: "object",
      properties: {
        day: { type: "string", description: "Its UTC day, such as 2026-11-12" },
        text: { type: "string", maxLength: 140, description: "What happened, at most 140 characters" },
        site_id: { type: "string", description: "Its site; left out, every site" },
      },
      required: ["day", "text"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addResultsNote(getDb(), ctx.user, { day: args.day, text: args.text, site_id: args.site_id });
    if (isRefused(done)) return refuse(done.error);
    return answer({ note_id: done.id, day: done.day, text: done.text, site_id: done.siteId });
  },
};

const removeResultsNoteTool: Tool = {
  def: {
    name: "remove_results_note",
    title: "Remove a note from the website's chart",
    description: `Remove a note from Results, Website's chart: its writer, or a person who can manage ${HEAD.name}. It is kept, never drawn again.`,
    inputSchema: { type: "object", properties: { note_id: { type: "string", description: "The note, from add_results_note or get_website_results' marks" } }, required: ["note_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await removeResultsNote(getDb(), ctx.user, String(args.note_id ?? ""));
    if (isRefused(done)) return refuse(done.error);
    return answer({ note_id: done.id, removed: true });
  },
};

export const analyticsTools: readonly Tool[] = [getWebsiteBreakdownTool, getRightNowTool, addResultsNoteTool, removeResultsNoteTool, ...analyticsGoalTools, ...analyticsShareTools, ...analyticsReportTools];
