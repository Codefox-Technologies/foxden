import { isNull } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { trackedSites } from "@/lib/db/schema";
import type { AskRule, TrackingMode } from "@/lib/db/schema/revenue";
import { companyBrand } from "@/lib/settings/workspace";
import { cardLook, type CardLook } from "./card";
import { CLICK_KINDS } from "./collect";
import { EU_ZONES, UK_ZONES, UNKNOWN_ZONES } from "./regions";
import { getRevenueSettings, shownCardWords, type RevenueSettingsRow } from "./rules";
import { CARD_CSS } from "./card";
import { ASK_SCRIPT, TRACK_SCRIPT } from "./script-source";
import { onSitesChanged, type TrackedSiteRow } from "./sites";
import { cookieSeconds, type CardWords } from "./words";

/**
 * Revenue's part of the one script on a company's website: the two pinned modules the blog's loader serves
 * (`trackModule`, `askModule`), and the `tracking` data of its config answer. The blog's config route checks the
 * origin against its own site first; this answers null for any host no live tracked site (count or remember, not
 * archived) has.
 */

export interface TrackingData {
  v: 1;
  site: string;
  mode: Exclude<TrackingMode, "off">;
  hosts: string[];
  cookieDomain: string | null;
  /** Each region's rule; `unknown` is already resolved (asked first, or the rule for everywhere else). */
  rules: { eu: AskRule; uk: AskRule; elsewhere: AskRule; unknown: AskRule };
  /** The region lists as `|zone|zone|`, so a lookup is one indexOf; `none` holds the names that place nobody. */
  zones: { eu: string; uk: string; none: string };
  /** The campaign tags read from an address (`utm_<tag>`), in the order the event carries them. */
  tags: readonly string[];
  /** The ad click ids told apart, in the order they are looked for. */
  clicks: readonly string[];
  words: CardWords;
  privacy: string | null;
  brand: CardLook;
  wordsVersion: string;
  keepClicks: boolean;
  /** A browser's Global Privacy Control is a no to remembering and click ids (the company's switch, on by default). */
  gpc: boolean;
  /** How long the visitor and answer cookies last, in seconds (the visits' keeping period; 25 months until deleted). */
  age: number;
  /** A told visitor is remembered from the first page and reads a notice (the default); false: only after a yes. */
  notice: boolean;
  /** The site reads an ad click id's kind only after a yes (its switch); else on every counted page without GPC. */
  clicksAfterYes: boolean;
  /** The collector, under Growth's origin (`api.base`). */
  collect: string;
  events?: { named: boolean; auto: readonly string[]; engagement: boolean; endings: readonly string[] };
  /** On a Growth page that carries the module inline, the page's id: its views are the pages area's, its visits ours. */
  page?: string;
}

const ZONES = { eu: `|${EU_ZONES.join("|")}|`, uk: `|${UK_ZONES.join("|")}|`, none: `|${UNKNOWN_ZONES.join("|")}|` };
const TAGS = ["source", "medium", "campaign", "content", "term"] as const;

/**
 * Read at most every 30 seconds and forgotten on any change, so neither the config answer nor the collector asks the
 * database on a visitor's request.
 */
export interface SitesNow {
  byId: Map<string, TrackedSiteRow>;
  byHost: Map<string, TrackedSiteRow>;
}
let cached: { at: number; sites: SitesNow } | null = null;
let loading: Promise<SitesNow> | null = null;
let rulesHeld: { at: number; rules: Promise<RevenueSettingsRow> } | null = null;
onSitesChanged(() => {
  cached = null;
  rulesHeld = null;
});

/** Held 30 seconds, forgotten on a change: a visitor's path never waits on a read. */
export function rulesNow(dbx: DbOrTx = getDb()): Promise<RevenueSettingsRow> {
  if (!rulesHeld || Date.now() - rulesHeld.at >= 30_000) {
    const rules = getRevenueSettings(dbx);
    rulesHeld = { at: Date.now(), rules };
    rules.catch(() => {
      rulesHeld = null;
    });
  }
  return rulesHeld.rules;
}

/** What is held now without waiting, or null before the first read (or after a change). */
export const sitesHeld = (): SitesNow | null => (cached && Date.now() - cached.at < 30_000 ? cached.sites : null);

export async function sitesNow(dbx: DbOrTx = getDb()): Promise<SitesNow> {
  const held = sitesHeld();
  if (held) return held;
  loading ??= dbx
    .select()
    .from(trackedSites)
    .where(isNull(trackedSites.archivedAt))
    .then((rows) => {
      const sites: SitesNow = { byId: new Map(), byHost: new Map() };
      for (const row of rows) {
        sites.byId.set(row.id, row);
        if (row.mode !== "off") for (const host of row.hosts) sites.byHost.set(host, row);
      }
      cached = { at: Date.now(), sites };
      return sites;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The host of an origin as a browser sends it (`https://www.larkmoor-supply.com`), or null. */
export function originHost(origin: string | null | undefined): string | null {
  if (!origin) return null;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

export async function trackingData(dbx: DbOrTx, site: TrackedSiteRow): Promise<TrackingData | null> {
  if (site.mode === "off" || site.archivedAt) return null;
  const [rules, brand] = await Promise.all([rulesNow(dbx), companyBrand()]);
  return {
    v: 1,
    site: site.id,
    mode: site.mode,
    hosts: site.hosts,
    cookieDomain: site.cookieDomain,
    rules: { eu: rules.ruleEu, uk: rules.ruleUk, elsewhere: rules.ruleElsewhere, unknown: rules.ruleUnknown === "ask" ? "ask" : rules.ruleElsewhere },
    zones: ZONES,
    tags: TAGS,
    clicks: CLICK_KINDS,
    words: shownCardWords(rules),
    privacy: rules.privacyUrl,
    brand: cardLook(brand?.accent ?? null, brand?.logoUrl ?? null),
    wordsVersion: rules.wordsVersion,
    keepClicks: rules.keepClickIds,
    age: cookieSeconds(rules.visitsKeepMonths),
    gpc: rules.honourGpc,
    clicksAfterYes: site.clicksAfterYes,
    notice: !site.rememberAfterYes,
    collect: `/w/${site.id}`,
    ...(site.collectEvents || site.collectAuto.length || site.collectEngagement
      ? { events: { named: site.collectEvents, auto: site.collectAuto, engagement: site.collectEngagement, endings: site.fileEndings } }
      : {}),
  };
}

/** The `tracking` field of the loader's config answer for a request from `origin`, or null. */
export async function trackingFor(origin: string): Promise<TrackingData | null> {
  const host = originHost(origin);
  if (!host) return null;
  const site = (await sitesNow()).byHost.get(host);
  return site ? trackingData(getDb(), site) : null;
}

export const trackModule = { name: "track", text: TRACK_SCRIPT, config: (origin: string) => trackingFor(origin) } as const;
export const askModule = { name: "ask", text: ASK_SCRIPT, config: async (_origin: string) => null } as const;

/**
 * Only while a live site remembers on `host` is a remembered browser's `_gv` worth anything there: a leftover cookie
 * joins nothing once the company stops remembering.
 */
export async function rememberingSiteOn(host: string, dbx: DbOrTx = getDb()): Promise<TrackedSiteRow | null> {
  const h = host.toLowerCase();
  const sites = await sitesNow(dbx);
  return [...sites.byId.values()].find((s) => s.mode === "remember" && (s.hosts.includes(h) || (s.cookieDomain !== null && (h === s.cookieDomain || h.endsWith(`.${s.cookieDomain}`))))) ?? null;
}

/**
 * A Growth page on a host that a remembering site covers carries the same pinned modules inline, as one script the
 * page's policy names by its hash. Its view is the pages area's alone and never counted again. A blog post (`pageId`
 * null) carries it the same way; the blog counts its view itself.
 */
export async function inlineTrackingFor(host: string, pageId: string | null, dbx: DbOrTx = getDb()): Promise<{ script: string; style: string } | null> {
  const site = await rememberingSiteOn(host, dbx);
  if (!site) return null;
  const data = await trackingData(dbx, site);
  if (!data) return null;
  // The logo stays out on a Growth page: the page's policy allows images from its own host only.
  const json = JSON.stringify({ ...data, brand: data.brand ? { ...data.brand, logo: null } : data.brand, ...(pageId ? { page: pageId } : {}) }).replace(/</g, "\\u003c");
  const stand = `(function(){var D=${json},M={},S=window.SiteSignup=window.SiteSignup||{q:[]};S.allowRemembering=S.allowRemembering||function(){};S.module=function(n,f){M[n]=f({base:"",external:false,load:function(m){return Promise.resolve(M[m])}},n=="track"?D:null)}})();`;
  return { script: `${stand}\n${ASK_SCRIPT}\n${TRACK_SCRIPT}`, style: CARD_CSS };
}
