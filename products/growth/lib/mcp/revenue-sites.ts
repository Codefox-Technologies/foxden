import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { siteHealth } from "@/lib/revenue/health";
import { cardWords, getRevenueSettings, privacyWords, ruleChangeWords, setTrackingRules, type RevenueSettingsRow } from "@/lib/revenue/rules";
import { addTrackedSite, archiveTrackedSite, getTrackedSite, listTrackedSites, siteAskWords, updateTrackedSite, type TrackedSiteView } from "@/lib/revenue/sites";
import { CHOICES_SNIPPET, CONSENT_CALL, COUNSEL_LINE, DEFAULT_KNOWN_LINE, EXTERNAL_ATTRIBUTE, FIXED_RULES, MODE_WORDS, ONE_LINE, ON_YOUR_SITE_WORDS, RULE_WORDS, UNKNOWN_RULE_WORDS } from "@/lib/revenue/words";
import { sitesListingHosts } from "@/lib/sites/sites";
import { answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";
import { HEAD } from "@/lib/brand/head";
import { spikeOf } from "@/lib/analytics/alerts";

/**
 * A tool's raise waits for a person while the hold is on (a site made live, a mode raised, an address added, joining
 * from emails, click ids, a longer keeping period); a lowering applies at once. Only a person releases or sends back
 * an ask, on its page.
 */

const SITE_ID = { type: "string", description: "A site_id from list_tracked_sites" } as const;
const MODE = { type: "string", enum: ["off", "count", "remember"], description: "off; count (pages and sources, nothing stored on the visitor's device); remember (as count, and a cookie so visits join a person: from the first page where visitors are told, after a yes where they are asked)" } as const;
const NOTE = { type: "string", maxLength: 500, description: "For the person who releases a raise: why" } as const;

export const siteOut = (v: TrackedSiteView) => ({
  site_id: v.site.id,
  name: v.site.name,
  hosts: v.site.hosts,
  cookie_domain: v.site.cookieDomain,
  mode: v.site.mode,
  mode_words: MODE_WORDS[v.site.mode].line,
  clicks_after_yes: v.site.clicksAfterYes,
  needs_privacy_notice: v.site.needsPrivacyNotice,
  remember_after_yes: v.site.rememberAfterYes,
  views_only: v.site.viewsOnly,
  no_countries: v.site.noCountries,
  regions: v.site.regions,
  devices_after_yes: v.site.devicesAfterYes,
  collect: { events: v.site.collectEvents, auto: v.site.collectAuto, engagement: v.site.collectEngagement, file_endings: v.site.fileEndings },
  spike_alert: ((a) => ({ on: a.on, times: a.times, at_least: a.atLeast, destination_id: a.destinationId }))(spikeOf(v.site.spikeAlert)),
  archived: v.site.archivedAt !== null,
  last_heard_at: iso(v.site.lastHeardAt),
  last_heard_host: v.site.lastHeardHost,
  waiting: v.site.askedAt
    ? { asks: siteAskWords(v.site), mode: v.site.askedMode, add_hosts: v.site.askedHosts, switches: v.site.askedFlags, collect: v.site.askedCollect, asked_at: iso(v.site.askedAt), asked_by: v.askedByName, note: v.site.askNote }
    : null,
  sent_back: v.site.sentBackNote,
});

const rulesOut = (r: RevenueSettingsRow) => ({
  rules: { eu: r.ruleEu, uk: r.ruleUk, elsewhere: r.ruleElsewhere, unknown: r.ruleUnknown },
  rule_words: { ask: RULE_WORDS.ask.line, tell: RULE_WORDS.tell.line, unknown: UNKNOWN_RULE_WORDS[r.ruleUnknown].line },
  always: FIXED_RULES,
  counsel: COUNSEL_LINE,
  words: cardWords(r),
  words_set: Object.fromEntries(Object.keys(cardWords(r)).map((k) => [k, r[k as keyof ReturnType<typeof cardWords>] !== null])),
  words_version: r.wordsVersion,
  privacy_url: r.privacyUrl,
  visits_keep_months: r.visitsKeepMonths,
  join_from_email: r.joinFromEmail,
  tag_email_links: r.tagEmailLinks,
  keep_click_ids: r.keepClickIds,
  honour_gpc: r.honourGpc,
  known_needs_yes: r.knownNeedsYes,
  known_line: r.knownLine ?? DEFAULT_KNOWN_LINE,
  waiting: r.askedRules && r.askedAt ? { asks: Object.entries(r.askedRules).map(([k, v]) => ruleChangeWords(r, k, v)), asked_at: iso(r.askedAt), note: r.askNote } : null,
  sent_back: r.sentBackNote,
});

/** The line counts only on an address a live site lists, so a host none lists is named with the way to fix it. */
function onYourSiteOut(hosts: Awaited<ReturnType<typeof sitesListingHosts>>) {
  const missing = hosts.filter((h) => !h.sites.some((s) => s.live)).map((h) => h.host);
  return {
    hosts: hosts.map((h) => ({ host: h.host, sites: h.sites.filter((s) => s.live).map((s) => ({ site_id: s.id, name: s.name })) })),
    missing,
    words: missing.map((h) => ON_YOUR_SITE_WORDS.missing(h)),
  };
}

const listTrackedSitesTool: Tool = {
  def: {
    name: "list_tracked_sites",
    title: "List tracked sites",
    description:
      `List the company's own websites ${HEAD.name} counts visits on, as Settings, Websites shows them: each site_id, name, hosts, ` +
      "mode (off, count, remember), when it was last heard from, and a raise waiting for a person. archived: true lists archived " +
      "sites too. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "Also list archived sites" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => answer({ line: ONE_LINE, sites: (await listTrackedSites(getDb(), { archived: args.archived === true })).map(siteOut) }),
};

const getTrackedSiteTool: Tool = {
  def: {
    name: "get_tracked_site",
    title: "Get a tracked site",
    description:
      "One tracked site as its page shows it: hosts, cookie domain, mode, when it was last heard from, a waiting raise, how it " +
      "reaches the site (the one line from On your site, the Privacy choices link, the call for a consent tool of the company's " +
      "own), and its health (quiet for three days, events in the last ten minutes, hosts seen that are not its own, what was not " +
      "counted and why), and which site on On your site lists each host (on_your_site: the line counts only on an address a live " +
      "site there lists, so a host none lists counts nothing, named in missing with the way to fix it). Changes nothing.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const v = await getTrackedSite(getDb(), strArg(args.site_id));
    if (!v) return refuse(`There is no tracked site ${strArg(args.site_id)}. list_tracked_sites names each one.`);
    const h = await siteHealth(getDb(), v.site);
    return answer({
      ...siteOut(v),
      line: ONE_LINE,
      privacy_choices: CHOICES_SNIPPET,
      own_consent_tool: { attribute: EXTERNAL_ATTRIBUTE, call: CONSENT_CALL },
      health: {
        quiet: h.quiet,
        events_last_ten_minutes: h.events.length,
        hosts_seen_not_its_own: h.foreignHosts,
        not_counted_last_7_days: h.dropsByReason.map((d) => ({ reason: d.reason, words: d.words, events: d.dropped })),
        not_counted_yesterday_server_busy: h.busyYesterday,
      },
      on_your_site: onYourSiteOut(h.onYourSite),
    });
  },
};

const addTrackedSiteTool: Tool = {
  def: {
    name: "add_tracked_site",
    title: "Add a tracked site",
    description:
      "Add a website of the company's own to count visits on, for a manager: a name, its hosts (such as yourcompany.com and " +
      "www.yourcompany.com) and a mode (count by default; remember may go before the privacy notice's address is set). While the hold " +
      "is on the site is made off and its mode waits for a person (note says why). Refused for a host already on another site, an " +
      `address made of numbers, ${HEAD.name}'s own host or a suite app's. Returns the site, and which of its hosts no site on On your ` +
      "site lists yet (on_your_site.missing): nothing is counted on one until a site there lists it (update_site's origins; it need not show anything).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 80, description: "Yours to find it by" },
        hosts: { type: "array", items: { type: "string", maxLength: 253 }, minItems: 1, maxItems: 10, description: "Host names alone, such as www.yourcompany.com" },
        cookie_domain: { type: "string", maxLength: 253, description: "Optional: the domain every host ends in, for the remember cookie; worked out from the hosts when left out" },
        mode: MODE,
        note: NOTE,
      },
      required: ["name", "hosts"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await addTrackedSite(getDb(), ctx.user, { name: args.name, hosts: args.hosts, cookieDomain: args.cookie_domain, mode: args.mode, note: args.note }, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ ...siteOut((await getTrackedSite(getDb(), done.id))!), on_your_site: onYourSiteOut(await sitesListingHosts(getDb(), done.hosts)) });
  },
};

const updateTrackedSiteTool: Tool = {
  def: {
    name: "update_tracked_site",
    title: "Change a tracked site",
    description:
      "Change a tracked site, for a manager: name, hosts (the whole list), cookie domain, mode, and its own rules (clicks_after_yes, " +
      "needs_privacy_notice, remember_after_yes, views_only, no_countries, regions, devices_after_yes), and what its script collects (collect). " +
      "A raise (a mode up, a host added, a rule off that collects more) waits for a person while the hold is on (note says why); a " +
      "lowering (off, a mode down, a host removed, a rule on) applies at once; needs_privacy_notice off is refused while the hold is on. " +
      "Returns the site, with what waits.",
    inputSchema: {
      type: "object",
      properties: {
        site_id: SITE_ID,
        name: { type: "string", maxLength: 80, description: "A new name" },
        hosts: { type: "array", items: { type: "string", maxLength: 253 }, minItems: 1, maxItems: 10, description: "The whole list of host names" },
        cookie_domain: { type: "string", maxLength: 253, description: "The domain every host ends in; empty works it out from the hosts. Widening it is refused while the hold is on" },
        mode: MODE,
        clicks_after_yes: { type: "boolean", description: "Read which ad a visit came from only after the visitor's yes (off by default: every counted page). Visits only: a sign-up's click ids follow Settings, Privacy" },
        needs_privacy_notice: { type: "boolean", description: "Refuse to remember visitors until the privacy notice's address is set (off by default)" },
        remember_after_yes: { type: "boolean", description: "Remember a browser only after a yes, in every region (off by default: told visitors are remembered from the first page, with a notice)" },
        views_only: { type: "boolean", description: "Count page views and arrivals only, without telling visitors apart (off by default: unique visitors, visits, bounce rate and visit length are counted)" },
        no_countries: { type: "boolean", description: "Never look up the country a visitor's address belongs to (off by default: countries are counted)" },
        regions: { type: "boolean", description: "Read regions (states, provinces) as well as countries (off by default; about 300 MB more memory)" },
        devices_after_yes: { type: "boolean", description: "Count device, browser and system only for visitors who said yes (off by default: on every counted page)" },
        collect: {
          type: "object",
          description: "What the site's script sends beyond pages, each on by default: named actions (button clicks, SiteSignup.event), the automatic events, time on page and scroll depth",
          properties: {
            events: { type: "boolean", description: "Named actions: presses on data-signup-event and SiteSignup.event calls" },
            auto: { type: "array", items: { type: "string", enum: ["outbound", "download", "form", "not_found"] }, description: "The automatic events, the whole list: outbound link clicks, file downloads, form submissions, not-found pages" },
            engagement: { type: "boolean", description: "Time on page and scroll depth, when a page is left" },
            file_endings: { type: "array", items: { type: "string", maxLength: 10 }, maxItems: 30, description: "The whole list of file endings that count as downloads, such as pdf and zip" },
          },
        },
        // A manager's; pointing it at a channel is refused while the hold is on.
        spike_alert: {
          type: "object",
          description: "Tell the managers when the last hour's page views jump: on, times (2 to 10, 3 by default) the hour's usual, at_least (20 to 10,000 views, 50 by default), and a destination_id to post to (list_destinations; empty for none)",
          properties: { on: { type: "boolean" }, times: { type: "integer", minimum: 2, maximum: 10 }, at_least: { type: "integer", minimum: 20, maximum: 10000 }, destination_id: { type: "string" } },
        },
        note: NOTE,
      },
      required: ["site_id"],
    },
    annotations: { ...CHANGE, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await updateTrackedSite(
      getDb(),
      ctx.user,
      strArg(args.site_id),
      {
        name: args.name,
        hosts: args.hosts,
        cookieDomain: args.cookie_domain,
        mode: args.mode,
        clicks_after_yes: args.clicks_after_yes,
        needs_privacy_notice: args.needs_privacy_notice,
        remember_after_yes: args.remember_after_yes,
        views_only: args.views_only,
        no_countries: args.no_countries,
        regions: args.regions,
        devices_after_yes: args.devices_after_yes,
        collect: args.collect,
        spike_alert: args.spike_alert,
        note: args.note,
      },
      "tool",
    );
    if (isRefused(done)) return refuse(done.error);
    return answer(siteOut((await getTrackedSite(getDb(), done.id))!));
  },
};

const archiveTrackedSiteTool: Tool = {
  def: {
    name: "archive_tracked_site",
    title: "Archive a tracked site",
    description: "Stop counting on a site and keep its counts, for a manager; any waiting raise closes. Never held. Returns the site.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveTrackedSite(getDb(), ctx.user, strArg(args.site_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(siteOut((await getTrackedSite(getDb(), done.id))!));
  },
};

const getTrackingRulesTool: Tool = {
  def: {
    name: "get_tracking_rules",
    title: "Get the rules for asking",
    description:
      "The rules for asking visitors, as Settings, Websites shows them: each region's rule (ask first, or tell and let them " +
      "say no), what always holds, the card's words, the privacy notice's address, how long remembered visits are kept, joining " +
      "visitors from emails, tagging email links, keeping ad click ids, and a change waiting for a person. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer(rulesOut(await getRevenueSettings(getDb()))),
};

const WORD = (max: number) => ({ type: ["string", "null"], maxLength: max, description: `The words, or null for ${HEAD.name}'s default` });

const setTrackingRulesTool: Tool = {
  def: {
    name: "set_tracking_rules",
    title: "Change the rules for asking",
    description:
      "Change any of the rules for asking, for a manager; leave out what stays. A raise waits for a person while the hold is on " +
      "(a region to tell, rule_unknown to elsewhere, any of the card's words or the privacy notice's address changed, join_from_email on, keep_click_ids on, known_needs_yes off, " +
      "a longer visits_keep_months or null; note says why); honour_gpc off is a person's, on the screen, always; the rest applies at once. Returns the rules, with what applied and what waits.",
    inputSchema: {
      type: "object",
      properties: {
        rule_eu: { type: "string", enum: ["ask", "tell"], description: "The European Union, the EEA and Switzerland" },
        rule_uk: { type: "string", enum: ["ask", "tell"], description: "The United Kingdom" },
        rule_elsewhere: { type: "string", enum: ["ask", "tell"], description: "Everywhere else" },
        rule_unknown: { type: "string", enum: ["ask", "elsewhere"], description: "A time zone that places nobody (UTC, Etc/): ask first, or as everywhere else" },
        words: {
          type: "object",
          properties: {
            countTitle: WORD(80),
            countBody: WORD(400),
            rememberTitle: WORD(80),
            rememberBody: WORD(400),
            yesCount: WORD(40),
            yesRemember: WORD(40),
            noLabel: WORD(40),
            noticeTitle: WORD(80),
            noticeBody: WORD(400),
            yesNotice: WORD(40),
          },
          description: "The card's words, each optional",
        },
        privacy_url: { type: ["string", "null"], maxLength: 2000, description: "The https address of the company's privacy notice; null removes it" },
        visits_keep_months: { type: ["integer", "null"], minimum: 1, maximum: 25, description: "How long remembered visits are kept, 1 to 25 months; null keeps them until deleted (the default)" },
        join_from_email: { type: "boolean", description: "Join a remembered visitor to the person who clicked a link in an email" },
        tag_email_links: { type: "boolean", description: "Add campaign tags to links to the company's sites as they are clicked" },
        keep_click_ids: { type: "boolean", description: "Keep ad click ids for 90 days, to measure ads once conversions are connected; never for a person who said no to ads" },
        honour_gpc: { type: "boolean", description: "Treat a browser's Global Privacy Control as a no (on by default); a tool may turn it on, never off" },
        known_needs_yes: {
          type: "boolean",
          description: "Off (the default): a remembered browser joined to a person lets forms and surveys know them. On: the remember question gains known_line, and only a yes to it counts; turning it off waits for a person while the hold is on",
        },
        known_line: { type: ["string", "null"], maxLength: 240, description: "The sentence added while known_needs_yes is on, or null for the default" },
        note: NOTE,
      },
    },
    annotations: { ...CHANGE, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await setTrackingRules(getDb(), ctx.user, args, "tool");
    if (isRefused(done)) return refuse(done.error);
    return answer({ ...rulesOut(done.rules), applied: done.applied, asked: done.asked });
  },
};

const getPrivacyWordsTool: Tool = {
  def: {
    name: "get_privacy_words",
    title: "Get the words for the privacy notice",
    description:
      `The words for the company's privacy notice, written by ${HEAD.name} from the tracking settings and the sites (what is counted, ` +
      "who is asked first, what is remembered and for how long, the join, click ids, the ways to say no), for the company to " +
      "adapt, as it answers for its own use. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    return answer({ ...(await privacyWords(getDb())), counsel: COUNSEL_LINE });
  },
};

export const revenueSiteTools: readonly Tool[] = [
  listTrackedSitesTool,
  getTrackedSiteTool,
  addTrackedSiteTool,
  updateTrackedSiteTool,
  archiveTrackedSiteTool,
  getTrackingRulesTool,
  setTrackingRulesTool,
  getPrivacyWordsTool,
];
