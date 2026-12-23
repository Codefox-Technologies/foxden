import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { inArray } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { forms, guides, users } from "@/lib/db/schema";
import { siteSurveyStates } from "@/lib/feedback/site-surveys";
import { openSiteChange } from "@/lib/sites/held-changes";
import { placeholder, snippet } from "@/lib/sites/loader";
import { POPUP_DEVICES, POPUP_OPENS, POPUP_REMEMBER, POPUP_WHERE, popupOf, setPopup, turnOffPopup, turnOnPopup, type SitePopup } from "@/lib/sites/popup";
import { SITE_RESULT_DAYS, siteResults } from "@/lib/sites/results";
import { archiveSite, columnOf, createSite, getSite, listSites, restoreSite, seenFrom, siteAnswers, SITE_STATES, siteState, turnOffSite, updateSite, type SiteInput, type SiteRow, type SiteState } from "@/lib/sites/sites";
import { siteAskFingerprint, turnOnSite } from "@/lib/sites/switched-off";
import { POPUP_LIMITS, SITE_ASK_COPY, SITE_LIMITS, SITE_REFUSE } from "@/lib/sites/words";
import { WALL_LIMITS, wallPlaceholder, wallsOf } from "@/lib/sites/walls";
import { ADD, answer, CHANGE, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * Adding a site, changing its addresses or privacy notice and turning one on are a manager's. While the hold is on, a
 * site a tool adds is switched off, turning one on is an ask, and a change to a live site's public parts waits; a
 * tool turning the pop-up on is always an ask. Turning a site or its pop-up off, and archiving, are never held.
 */

const SITE_ID = { type: "string", description: "A site_id from list_sites" } as const;
const NOTE = { type: "string", maxLength: 500, description: "Optional: a note the person who decides reads" } as const;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const SITE_PROPS = {
  name: { type: "string", maxLength: SITE_LIMITS.name, description: "What the team calls it (only the team sees it; it changes at once)" },
  origins: {
    type: "array",
    items: { type: "string" },
    maxItems: SITE_LIMITS.origins,
    description: "The website's addresses, https and the host with nothing after it, such as https://www.example.com and https://example.com (1 to 5). A manager's.",
  },
  privacy_url: { type: "string", description: "The website's privacy notice, a page's full https address: the forms and guides link to it, and leave the link out until it is set. A manager's." },
  needs_privacy_notice: { type: "boolean", description: "Refuse to show forms and guides until the privacy notice's address is set (off by default). A manager's; turning it off is refused while the hold is on." },
} as const;

const PIECE_PROPS = {
  form_ids: { type: "array", items: { type: "string" }, description: "The live sign-up forms (list_forms) the website may show, in order; the whole list" },
  guide_ids: { type: "array", items: { type: "string" }, description: "The live guides (list_guides) the website may show, in order; the whole list" },
} as const;

const WALL_PROPS = {
  walls: {
    type: "array",
    maxItems: WALL_LIMITS.walls,
    description:
      "Its testimonial walls, the whole list (at most 5): each { key (keep it to change that wall; leave it out for a new " +
      "one), name (the team's), heading, testimonial_ids (agreed testimonials from list_testimonials, at most 12, in order), " +
      "layout (grid or list) }. A wall draws where its placeholder is (get_site names it), only the testimonials that may " +
      "be used at that moment.",
    items: {
      type: "object",
      properties: {
        key: { type: "string" },
        name: { type: "string", maxLength: WALL_LIMITS.name },
        heading: { type: "string", maxLength: WALL_LIMITS.heading },
        testimonial_ids: { type: "array", items: { type: "string" }, maxItems: WALL_LIMITS.testimonials },
        layout: { type: "string", enum: ["grid", "list"] },
      },
      required: ["name"],
    },
  },
} as const;

const wallsIn = (raw: unknown): unknown =>
  Array.isArray(raw)
    ? raw.map((w) => {
        if (!w || typeof w !== "object") return w;
        const o = w as Record<string, unknown>;
        return { key: o.key, name: o.name, heading: o.heading, testimonialIds: o.testimonial_ids, layout: o.layout };
      })
    : raw;

function inputOf(args: Record<string, unknown>): SiteInput {
  return { name: args.name, origins: args.origins, privacyUrl: args.privacy_url, needsPrivacyNotice: args.needs_privacy_notice, formIds: args.form_ids, guideIds: args.guide_ids, walls: wallsIn(args.walls) };
}

async function names(dbx: DbOrTx, ids: Array<string | null>): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => x !== null))];
  const rows = want.length ? await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, want)) : [];
  return new Map(rows.map((r) => [r.id, r.name]));
}

const popupOut = (p: SitePopup, on: boolean) => ({
  on,
  form_id: p.piece?.kind === "form" ? p.piece.id : null,
  guide_id: p.piece?.kind === "guide" ? p.piece.id : null,
  heading: p.heading,
  line: p.line,
  image: p.image || null,
  opens: p.opens,
  seconds: p.seconds,
  percent: p.percent,
  where: p.where,
  paths: p.paths,
  devices: p.devices,
  remember: p.remember,
  remember_after_yes: p.rememberAfterYes,
  days: p.days,
});

const siteOut = (s: SiteRow) => ({
  site_id: s.id,
  name: s.name,
  key: s.publicKey,
  origins: s.origins,
  privacy_url: s.privacyUrl || null,
  needs_privacy_notice: s.needsPrivacyNotice,
  state: siteState(s),
  answers: siteAnswers(s),
  form_ids: s.formIds,
  guide_ids: s.guideIds,
  popup: popupOut(popupOf(s.popup), s.popupOn),
  walls: wallsOf(s.walls).map((w) => ({ key: w.key, name: w.name, heading: w.heading, testimonial_ids: w.testimonialIds, layout: w.layout, placeholder: wallPlaceholder(w.key) })),
  updated_at: s.updatedAt.toISOString(),
});

const listSitesTool: Tool = {
  def: {
    name: "list_sites",
    title: "List the company's websites",
    description:
      "List the company's own websites as On your site shows them, most recently changed first: each site_id, name, " +
      "addresses (origins), state (live: its line draws its forms and guides; waiting: a tool asked to turn it on; " +
      "switched_off; archived), how many forms and guides it may show, whether a change waits for a person, and when " +
      "its website last asked for what to show (last_seen_at). state narrows it (archived lists the archived ones). " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { state: { type: "string", enum: SITE_STATES, description: "Only sites in this state" } } },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const state = typeof args.state === "string" && (SITE_STATES as readonly string[]).includes(args.state) ? (args.state as SiteState) : undefined;
    const rows = await listSites(getDb(), { state });
    const surveysOn = await siteSurveyStates(getDb(), rows.map((s) => s.id));
    return answer({
      sites: rows.map((s) => {
        const seen = seenFrom(s).filter((x) => x.at);
        return { site_id: s.id, name: s.name, origins: s.origins, state: s.state, pieces: s.formIds.length + s.guideIds.length, popup_on: s.popupOn, change_waits: s.changeWaits, last_seen_at: seen.length ? new Date(Math.max(...seen.map((x) => x.at!.getTime()))).toISOString() : null, surveys: surveysOn.get(s.id) ?? [] };
      }),
    });
  },
};

const getSiteTool: Tool = {
  def: {
    name: "get_site",
    title: "Get a website",
    description:
      "Read one of the company's websites as its page shows it: its addresses, privacy notice and state; the one line " +
      "to paste before </body> on every page of the website (snippet) and, for each form and guide it may show, the " +
      "placeholder to put where it should appear; its testimonial walls, each with its placeholder; its pop-up (on or off, " +
      "what it offers, its words and rules); when its " +
      "website last asked for what to show, per address; and what waits for a person: a tool's ask to turn it on, or a " +
      "held change (its fields). fingerprint is what turn_on_site may carry. surveys are the surveys put on it, by key " +
      "and state (turn_off_site_survey stops one). Changes nothing.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const site = await getSite(db, strArg(args.site_id));
    if (!site) return refuse(SITE_REFUSE.notFound);
    const [held, formRows, guideRows] = await Promise.all([
      openSiteChange(db, site.id),
      site.formIds.length ? db.select({ id: forms.id, name: forms.name, key: forms.publicKey }).from(forms).where(inArray(forms.id, site.formIds)) : Promise.resolve([]),
      site.guideIds.length ? db.select({ id: guides.id, name: guides.name, key: guides.publicKey }).from(guides).where(inArray(guides.id, site.guideIds)) : Promise.resolve([]),
    ]);
    const who = await names(db, [site.askedBy, held?.askedBy ?? null]);
    return answer({
      ...siteOut(site),
      snippet: snippet(env().BASE_URL, site.publicKey),
      forms: site.formIds.flatMap((id) => formRows.filter((f) => f.id === id).map((f) => ({ form_id: f.id, name: f.name, key: f.key, placeholder: placeholder("form", f.key) }))),
      guides: site.guideIds.flatMap((id) => guideRows.filter((g) => g.id === id).map((g) => ({ guide_id: g.id, name: g.name, key: g.key, placeholder: placeholder("guide", g.key) }))),
      seen_from: seenFrom(site).map((s) => ({ origin: s.origin, at: iso(s.at) })),
      ask: site.askedAt ? { asked_by: who.get(site.askedBy ?? "") ?? null, asked_at: iso(site.askedAt), note: site.askNote, asks: SITE_ASK_COPY.asks } : null,
      change_waiting: held ? { change_id: held.id, fields: held.fields.map(columnOf), asked_by: who.get(held.askedBy ?? "") ?? null, asked_at: iso(held.askedAt), note: held.askNote } : null,
      fingerprint: site.switchedOffAt ? siteAskFingerprint(site) : null,
      surveys: (await siteSurveyStates(db, [site.id])).get(site.id) ?? [],
    });
  },
};

const createSiteTool: Tool = {
  def: {
    name: "create_site",
    title: "Add a website to show sign-up forms and guides on",
    description:
      "Add one of the company's own websites, to show sign-up forms and guides on it from one line, as On your " +
      "site's Add a site does: its name and its addresses (https and the host only), and its privacy notice. A manager's. " +
      "Then choose what it may show (update_site with form_ids and " +
      "guide_ids) and give the website its line (get_site's snippet). While the hold is " +
      "on, the site is added switched off: its website shows nothing until a person turns it on, on its page (it waits " +
      "in list_waiting). Returns { site_id, name, state, answers, waiting }.",
    inputSchema: { type: "object", properties: { ...SITE_PROPS, note: NOTE }, required: ["name", "origins"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await createSite(getDb(), ctx.user, { name: args.name, origins: args.origins, privacyUrl: args.privacy_url, needsPrivacyNotice: args.needs_privacy_notice }, { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.id, name: done.name, state: siteState(done), answers: siteAnswers(done), waiting: done.askedAt ? { says: SITE_ASK_COPY.waits, href: `/sites/${done.id}` } : null });
  },
};

const updateSiteTool: Tool = {
  def: {
    name: "update_site",
    title: "Change what a website shows",
    description:
      "Change which newsletter sign-up forms and guides one of the company's websites shows, its testimonial walls, or its " +
      "addresses, as its page saves it: only what is given changes. Its addresses and privacy " +
      "notice are a manager's; the forms and guides it may show (each list given whole), anyone's; a website shows " +
      "them before it has a privacy notice, unless needs_privacy_notice. An archived site is not changed. While the " +
      "hold is on, a change to a live site's addresses, privacy notice, forms, guides or walls waits for a person to release it on the site's page, and the " +
      "site stays as it is; its name changes at once. Returns { site_id, changed, waiting }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID, ...SITE_PROPS, ...PIECE_PROPS, ...WALL_PROPS, note: NOTE }, required: ["site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateSite(getDb(), ctx.user, strArg(args.site_id), inputOf(args), { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, changed: done.changed, waiting: done.waiting ? { change_id: done.waiting.id, fields: done.waiting.fields, href: `/sites/${done.site.id}` } : null });
  },
};

const turnOnSiteTool: Tool = {
  def: {
    name: "turn_on_site",
    title: "Turn a website on",
    description:
      "Ask for a switched-off website to show its forms and guides again, as its page's Turn on does. While the hold is " +
      "on this is an ask: the site stays switched off and waits for a person on its page (list_waiting lists it), and a " +
      "manager turns it on as they read it, or anyone sends it back with a reason. With the hold off, a manager's call " +
      "turns it on at once; fingerprint (from get_site) refuses it if the site changed since. Returns { site_id, state, " +
      "answers, waiting }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID, fingerprint: { type: "string", description: "Optional: the fingerprint get_site answered" }, note: NOTE }, required: ["site_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await turnOnSite(getDb(), ctx.user, strArg(args.site_id), { via: "tool", fingerprint: typeof args.fingerprint === "string" ? args.fingerprint : undefined, note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, state: siteState(done.site), answers: siteAnswers(done.site), waiting: done.waiting ? { says: SITE_ASK_COPY.turnOnWaits, href: `/sites/${done.site.id}` } : null });
  },
};

const turnOffSiteTool: Tool = {
  def: {
    name: "turn_off_site",
    title: "Switch a website off",
    description:
      "Switch one of the company's websites off, as its page's Turn off does: its line draws nothing and its forms and " +
      "guides take nothing from it until a manager turns it on again. Anyone may; never held. Returns { site_id, state, " +
      "changed }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await turnOffSite(getDb(), ctx.user, strArg(args.site_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, state: siteState(done.site), changed: done.changed });
  },
};

const archiveSiteTool: Tool = {
  def: {
    name: "archive_site",
    title: "Archive a website",
    description: "Archive one of the company's websites, as its page's Archive does: its line draws nothing, and a change waiting for it closes. Never held. Returns { site_id, archived, changed }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveSite(getDb(), ctx.user, strArg(args.site_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, archived: true, changed: done.changed });
  },
};

const restoreSiteTool: Tool = {
  def: {
    name: "restore_site",
    title: "Bring back an archived website",
    description:
      "Bring an archived website back, as the archived list's Restore does: switched off, so its line draws nothing until " +
      "a manager turns it on. Returns { site_id, state, changed }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await restoreSite(getDb(), ctx.user, strArg(args.site_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, state: siteState(done.site), changed: done.changed });
  },
};

const getSiteResultsTool: Tool = {
  def: {
    name: "get_site_results",
    title: "Get On your site's results for a website and its pop-up",
    description:
      "How one of the company's websites did over the last days (7, 30 or 90; default 30), as its page's Results: for " +
      "each form and guide it shows, how often its line drew it and what came through it (sign-ups for a form, " +
      "requests for a guide), and in all; and its pop-up: how often it opened (shown), was closed, and the sign-ups and " +
      "requests made from it. Days are UTC days. Nothing about a visitor: the line sends nothing about who they are. " +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID, days: { type: "integer", enum: [...SITE_RESULT_DAYS], description: "The window: 7, 30 or 90 days (default 30)" } }, required: ["site_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const site = await getSite(db, strArg(args.site_id));
    if (!site) return refuse(SITE_REFUSE.notFound);
    const days = (SITE_RESULT_DAYS as readonly number[]).includes(Number(args.days)) ? Number(args.days) : 30;
    const r = await siteResults(db, site, days);
    return answer({ site_id: site.id, days: r.days, drawn: r.drawn, signups: r.signups, guide_requests: r.requests, popup: { shown: r.shown, closed: r.closed, signups: r.popupSignups, guide_requests: r.popupRequests }, pieces: r.pieces.map((p) => ({ kind: p.kind, id: p.id, name: p.name, drawn: p.drawn, came_through: p.came })) });
  },
};

const POPUP_SCHEMA = {
  type: "object",
  description: "Only what is given changes. One of form_id and guide_id names what it offers; empty clears it.",
  properties: {
    form_id: { type: "string", description: "A sign-up form the site shows (its form_ids), for the pop-up to offer" },
    guide_id: { type: "string", description: "A guide the site shows (its guide_ids), for the pop-up to offer" },
    heading: { type: "string", maxLength: POPUP_LIMITS.heading, description: "What visitors read first; needed to turn it on" },
    line: { type: "string", maxLength: POPUP_LIMITS.line, description: "A line under the heading, or empty" },
    image: { type: "string", description: "A picture's src from list_images or upload_image, or empty for none" },
    opens: { type: "string", enum: POPUP_OPENS, description: "delay: after some seconds on a page; scroll: after some of the page; exit: when the pointer leaves a wide window; button: only from a button carrying data-signup-open" },
    seconds: { type: "integer", minimum: POPUP_LIMITS.seconds[0], maximum: POPUP_LIMITS.seconds[1], description: "For delay: seconds on a page (never under 5)" },
    percent: { type: "integer", minimum: POPUP_LIMITS.percent[0], maximum: POPUP_LIMITS.percent[1], description: "For scroll: per cent of the page" },
    where: { type: "string", enum: POPUP_WHERE, description: "all: every page; only: pages whose address starts with paths; except: every page but those" },
    paths: { type: "array", items: { type: "string" }, maxItems: POPUP_LIMITS.paths, description: "Paths as an address on the site starts, such as /blog; the whole list" },
    devices: { type: "string", enum: POPUP_DEVICES, description: "all: every screen (a bar at the foot of a phone's); wide: wide screens only" },
    remember: { type: "string", enum: POPUP_REMEMBER, description: "visit: a closed or answered pop-up stays away for the visit; days (the default): for some days, deleted when the site's consent banner calls SiteSignup.allowRemembering(false)" },
    days: { type: "integer", minimum: POPUP_LIMITS.days[0], maximum: POPUP_LIMITS.days[1], description: "For days: how many (30 by default)" },
    remember_after_yes: { type: "boolean", description: "For days: keep them only once the consent banner calls SiteSignup.allowRemembering(true), the visit until then (off by default)" },
  },
} as const;

const setSitePopupTool: Tool = {
  def: {
    name: "set_site_popup",
    title: "Set a website's pop-up",
    description:
      "Set the pop-up a website opens to offer one of its sign-up forms or guides, as its page's Pop-up saves it: what it " +
      "offers (one the site shows), its heading, line and picture, when it opens (not in the first 5 seconds, at most " +
      "once a visit), on which pages and screens, and how long a closed one stays away. A plain No thanks is always " +
      "there. Anyone may. While the hold is on, a change to a pop-up that is on, on a site that is on, waits for a person " +
      "on the site's page. Returns { site_id, changed, popup, waiting }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID, popup: POPUP_SCHEMA, note: NOTE }, required: ["site_id", "popup"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setPopup(getDb(), ctx.user, strArg(args.site_id), args.popup, { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, changed: done.changed, popup: popupOut(popupOf(done.site.popup), done.site.popupOn), waiting: done.waiting ? { change_id: done.waiting.id, fields: done.waiting.fields, href: `/sites/${done.site.id}` } : null });
  },
};

const turnOnSitePopupTool: Tool = {
  def: {
    name: "turn_on_site_popup",
    title: "Turn a website's pop-up on",
    description:
      "Ask for a website's pop-up to open for its visitors, as its page's Pop-up switch does. It needs something the " +
      "site shows to offer, a heading and the site's privacy notice. While the hold is on this is always an ask: the " +
      "pop-up stays off and waits for a person on the site's page (list_waiting lists it), who turns it on as they read " +
      "it or sends it back with a reason. With the hold off it is turned on at once. Returns { site_id, popup_on, waiting }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID, note: NOTE }, required: ["site_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await turnOnPopup(getDb(), ctx.user, strArg(args.site_id), { via: "tool", note: args.note });
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, popup_on: done.site.popupOn, waiting: done.waiting ? { change_id: done.waiting.id, fields: done.waiting.fields, href: `/sites/${done.site.id}` } : null });
  },
};

const turnOffSitePopupTool: Tool = {
  def: {
    name: "turn_off_site_popup",
    title: "Turn a website's pop-up off",
    description: "Turn a website's pop-up off, as its page's Pop-up switch does: its pages open it no more. Anyone may; never held. Returns { site_id, popup_on, changed }.",
    inputSchema: { type: "object", properties: { site_id: SITE_ID }, required: ["site_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await turnOffPopup(getDb(), ctx.user, strArg(args.site_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_id: done.site.id, popup_on: done.site.popupOn, changed: done.changed });
  },
};

export const siteTools: readonly Tool[] = [
  listSitesTool,
  getSiteTool,
  createSiteTool,
  updateSiteTool,
  turnOnSiteTool,
  turnOffSiteTool,
  archiveSiteTool,
  restoreSiteTool,
  getSiteResultsTool,
  setSitePopupTool,
  turnOnSitePopupTool,
  turnOffSitePopupTool,
];
