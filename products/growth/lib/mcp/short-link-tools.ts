import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { createShortLink, getShortLink, linkClicks, linkClicksByDay, listShortLinks, turnOffShortLink, turnOnShortLink, updateShortLink, type ShortLinkView } from "@/lib/pages/links";
import { GEO_CREDIT } from "@/lib/analytics/geo";
import { linkParts } from "@/lib/pages/link-parts";
import { RESULT_DAYS, resultDays } from "@/lib/pages/results";
import { LINK_CLICK_WORDS, LINK_REFUSE } from "@/lib/pages/words";
import { answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * Making one, or turning one on, through a tool while the hold is on asks: a person turns it on or sends it back on
 * its page, never a tool. Turning one off is never held.
 */

const LINK_ID = { type: "string", description: "A link_id from list_short_links" } as const;
const DOMAIN_ID = {
  type: ["string", "null"],
  description: `The address it is shown, copied and printed on: a domain_id from list_page_domains, or null for ${HEAD.name}'s own. Left out of a new link: the newest ready address for short links`,
} as const;
const TAGS = {
  utm_source: { type: "string", maxLength: 60, description: "Campaign tag added where it goes: the source (for a page, its code when left out)" },
  utm_medium: { type: "string", maxLength: 60, description: "Campaign tag: the medium, such as flyer or post" },
  utm_campaign: { type: "string", maxLength: 60, description: "Campaign tag: the campaign" },
} as const;

const ENDS = {
  ends_at: { type: ["string", "null"], description: "When it ends (ISO 8601, at least a minute and at most five years ahead), or null for never. On a live link it may only come sooner" },
  after_end_page_id: { type: "string", description: "Once it has ended, send people to this page (list_pages) instead of telling them it has ended" },
  after_end_destination: { type: "string", maxLength: 2000, description: "Once it has ended, send people to this https address" },
  password: { type: "string", minLength: 12, maxLength: 256, description: "A password people outside type to get through (12 or more characters, not its code or name). Written, never answered. It does not hide the page it leads to" },
  tags: { type: "array", items: { type: "string", maxLength: 40 }, maxItems: 10, description: "Its tags (answered as link_tags), all of them, to find and filter links by; they change nothing about where it goes" },
} as const;

const linkOut = (v: ShortLinkView, clicks7?: number) => ({
  link_id: v.link.id,
  name: v.link.name,
  code: v.link.code,
  short_address: v.shortAddress,
  domain: v.domain ? { domain_id: v.domain.id, host: v.domain.host, serves: v.domain.serves, state: v.domain.state, removed: v.domain.removed } : null,
  address_ready: v.addressReady,
  ...(v.addressReady ? {} : { also_works_at: v.ownAddress }),
  state: v.link.state,
  // `tags` already names its campaign tags.
  link_tags: v.link.tags,
  ended: v.ended,
  ends_at: v.link.endsAt?.toISOString() ?? null,
  after_end: v.link.endsAt ? { page: v.afterEnd.page ? { page_id: v.afterEnd.page.id, name: v.afterEnd.page.name } : null, goes_to: v.afterEnd.goesTo } : null,
  has_password: v.hasPassword,
  // Its clicks' countries are not looked up.
  no_countries: v.link.noCountries,
  password_locked_today: v.passwordLockedToday,
  page: v.page ? { page_id: v.page.id, name: v.page.name, live: v.page.live } : null,
  destination: v.link.destination,
  goes_to: v.goesTo,
  tags: { utm_source: v.link.utmSource, utm_medium: v.link.utmMedium, utm_campaign: v.link.utmCampaign },
  waiting: v.link.state === "waiting" ? { asked_at: v.link.askedAt?.toISOString() ?? null, asked_by: v.askedByName ? { name: v.askedByName, agent: v.askedByAgent } : null, note: v.link.askNote } : null,
  sent_back: v.link.sentBackNote,
  ...(clicks7 === undefined ? {} : { clicks_7d: clicks7 }),
  created_at: v.link.createdAt.toISOString(),
});

const listShortLinksTool: Tool = {
  def: {
    name: "list_short_links",
    title: "List short links",
    description:
      "List the short links, newest first, as Pages, Short links shows them: each link_id, name, code, the address it is " +
      "shown on (domain) and its short_address as printed (address_ready false while that address does not point here " +
      "yet), state (live, waiting: a tool asked and it waits for a person, off; ended: live, its end passed), when it " +
      "ends and whether it asks a password, where it goes now, its campaign tags and its clicks in the last 7 days. " +
      "state, tag and query (words in the name or code) narrow the list. Changes nothing.",
    inputSchema: { type: "object", properties: { state: { type: "string", enum: ["live", "waiting", "off", "ended"], description: "Only links in this state (live leaves out the ended); every link when left out" }, tag: { type: "string", maxLength: 40, description: "Only links with this tag" }, query: { type: "string", maxLength: 120, description: "Only links whose name or code holds these words" }, limit: { type: "integer", minimum: 1, maximum: 200, description: "At most this many (default 200)" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const state = ["live", "waiting", "off", "ended"].includes(strArg(args.state)) ? (strArg(args.state) as "live" | "waiting" | "off" | "ended") : undefined;
    const views = await listShortLinks(db, { state, tag: strArg(args.tag) || undefined, query: strArg(args.query) || undefined, limit: typeof args.limit === "number" ? args.limit : undefined });
    const clicks = await linkClicks(db, views.map((v) => v.link.id));
    return answer({ links: views.map((v) => linkOut(v, clicks.get(v.link.id))) });
  },
};

const getShortLinkTool: Tool = {
  def: {
    name: "get_short_link",
    title: "Get a short link",
    description:
      "One short link, as its page shows it: where it goes now (a page sends nobody while it is not live), its tags, an " +
      "ask that waits, and its clicks for the last 7, 30 or 90 UTC days (days, default 30): by day, and by part: from " +
      "(the referring site's host, none, or other), devices (phone, tablet, computer, unknown) and via (qr: scanned, " +
      "link), with click_words saying what each counts. Nothing is kept about who clicked. Changes nothing.",
    inputSchema: { type: "object", properties: { link_id: LINK_ID, days: { type: "integer", enum: [...RESULT_DAYS], description: "How many days back (default 30)" } }, required: ["link_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const id = strArg(args.link_id);
    const view = await getShortLink(db, id);
    if (!view) return refuse(LINK_REFUSE.notFound(id));
    const days = resultDays(args.days);
    const [byDay, parts] = await Promise.all([linkClicksByDay(db, id, days), linkParts(db, id, days)]);
    return answer({
      ...linkOut(view),
      days,
      clicks: byDay.reduce((n, d) => n + d.clicks, 0),
      by_day: byDay,
      from: parts.from,
      devices: parts.devices,
      via: parts.via,
      // The analytics area's: two-letter countries (`unknown`: not placed), with the credit DB-IP's licence asks for.
      countries: parts.countries,
      ...(parts.countries.length ? { countries_credit: `${GEO_CREDIT.words} (${GEO_CREDIT.href})` } : {}),
      click_words: LINK_CLICK_WORDS.notes,
    });
  },
};

const createShortLinkTool: Tool = {
  def: {
    name: "create_short_link",
    title: "Make a short link",
    description:
      "Make a short link for a flyer, a post or a QR code: its code sends people to one of your pages (page_id, at its " +
      "live address) or an https address (destination), never both, with campaign tags added. code is chosen, or made; " +
      "domain_id is the address it is shown on (l.yourcompany.com/<code> on an address for short links). " +
      "While the hold is on it waits for a person to turn it on (note says why). Returns the link.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 120, description: "Yours to find it by" },
        page_id: { type: "string", description: "A page_id from list_pages" },
        destination: { type: "string", maxLength: 2000, description: "An https address" },
        code: { type: "string", maxLength: 40, description: "Lower-case letters, digits and hyphens, 3 to 40; made when left out" },
        domain_id: DOMAIN_ID,
        ...TAGS,
        ...ENDS,
        note: { type: "string", maxLength: 500, description: "For the person who turns it on: why, and where it will be used" },
      },
      required: ["name"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const made = await createShortLink(
      db,
      ctx.user,
      { name: args.name, pageId: args.page_id, destination: args.destination, code: args.code, domainId: args.domain_id, endsAt: args.ends_at, afterEndPageId: args.after_end_page_id, afterEndDestination: args.after_end_destination, password: args.password, tags: args.tags, utmSource: args.utm_source, utmMedium: args.utm_medium, utmCampaign: args.utm_campaign, note: args.note },
      "tool",
    );
    if (isRefused(made)) return refuse(made.error);
    return answer(linkOut((await getShortLink(db, made.id))!));
  },
};

const updateShortLinkTool: Tool = {
  def: {
    name: "update_short_link",
    title: "Change a short link",
    description:
      "Change a short link, as its page does: its name always; where it goes, its code, the address it is shown on and its tags only while it is not " +
      "live (turn_off_short_link first: people may have it already). An end may be set or brought nearer, and a password " +
      "set, on a live link at once; moving the end later, where it sends after, and remove_password wait until it is off. " +
      "A change to a waiting link sends the ask back. " +
      "Returns the link.",
    inputSchema: {
      type: "object",
      properties: {
        link_id: LINK_ID,
        name: { type: "string", maxLength: 120, description: "Its new name" },
        page_id: { type: "string", description: "Send it to this page instead (list_pages)" },
        destination: { type: "string", maxLength: 2000, description: "Send it to this https address instead" },
        code: { type: "string", maxLength: 40, description: "A new code: lower-case letters, digits and hyphens, 3 to 40" },
        domain_id: DOMAIN_ID,
        ...TAGS,
        ...ENDS,
        remove_password: { type: "boolean", description: "Take the password away (only while it is not live: it would open the link to anyone)" },
        no_countries: { type: "boolean", description: "Never look up the country a click's address belongs to (off by default). Turning it off again waits until the link is off" },
      },
      required: ["link_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const where = args.page_id !== undefined || args.destination !== undefined ? { pageId: args.page_id ?? "", destination: args.destination ?? "" } : {};
    const done = await updateShortLink(db, ctx.user, strArg(args.link_id), { name: args.name, ...where, code: args.code, domainId: args.domain_id, endsAt: args.ends_at, ...(args.after_end_page_id !== undefined || args.after_end_destination !== undefined ? { afterEndPageId: args.after_end_page_id ?? "", afterEndDestination: args.after_end_destination ?? "" } : {}), password: args.password, removePassword: args.remove_password === true, tags: args.tags, utmSource: args.utm_source, utmMedium: args.utm_medium, utmCampaign: args.utm_campaign, noCountries: args.no_countries });
    if (isRefused(done)) return refuse(done.error);
    return answer(linkOut((await getShortLink(db, done.id))!));
  },
};

const turnOnShortLinkTool: Tool = {
  def: {
    name: "turn_on_short_link",
    title: "Turn a short link on",
    description:
      "Turn an off short link on, so /go/<code> sends people on. While the hold is on this asks: the link waits for a " +
      "person to turn it on (note says why). Returns the link.",
    inputSchema: { type: "object", properties: { link_id: LINK_ID, note: { type: "string", maxLength: 500, description: "For the person who turns it on, while the hold is on: why" } }, required: ["link_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await turnOnShortLink(db, ctx.user, strArg(args.link_id), "tool", args.note);
    if (isRefused(done)) return refuse(done.error);
    return answer(linkOut((await getShortLink(db, done.id))!));
  },
};

const turnOffShortLinkTool: Tool = {
  def: {
    name: "turn_off_short_link",
    title: "Turn a short link off",
    description: "Turn a short link off: /go/<code> answers that it is no longer available, within 30 seconds. Never held; a waiting ask closes. Returns the link.",
    inputSchema: { type: "object", properties: { link_id: LINK_ID }, required: ["link_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const done = await turnOffShortLink(db, ctx.user, strArg(args.link_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(linkOut((await getShortLink(db, done.id))!));
  },
};

export const shortLinkTools: readonly Tool[] = [listShortLinksTool, getShortLinkTool, createShortLinkTool, updateShortLinkTool, turnOnShortLinkTool, turnOffShortLinkTool];
