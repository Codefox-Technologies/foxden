import { readAnalyticsEvent, type AnalyticsEvent } from "@/lib/analytics/collect";
import type { DropReason, RegionId } from "@/lib/db/schema/revenue";
import { BOTS, cleanSource, looksLikeToken } from "@/lib/pages/visits";

/**
 * Every part is cleaned before it is counted. The per-site log is held in memory for ten minutes, with no address and
 * no browser string in it.
 */

export const COLLECT_LIMITS = { body: 2_048, path: 300, tag: 60, host: 253, clickId: 200, log: 50, logMs: 10 * 60_000, logSites: 2_000 } as const;
export const SITE_ID = /^sit_[A-Za-z0-9]{16}$/;
export const CLICK_KINDS = ["gclid", "gbraid", "wbraid", "dclid", "msclkid", "li_fat_id", "ttclid", "fbclid"] as const;
export type ClickKind = (typeof CLICK_KINDS)[number];
const REGIONS: readonly RegionId[] = ["eu", "uk", "elsewhere", "unknown"];

export interface PageEvent {
  type: "page";
  path: string;
  arrival: boolean;
  referrer: string;
  tags: { source: string; medium: string; campaign: string; content: string; term: string };
  click: ClickKind | "";
  clickId: string | null;
  visitor: string | null;
  handle: string | null;
  region: RegionId;
  /** Sent from a Growth page that carries the script inline: part of a visit, never a second count. */
  growthPage: string | null;
  /** The page already counted, sent again on the visitor's yes so a remembered browser (and its handle) is kept: not counted twice. */
  again: boolean;
  /** The card's words version the page says its visitor was shown (`w`), when it is one; null otherwise. */
  words: string | null;
  /** Remembered on a notice where the visitor was told, with no yes (`n`). */
  told: boolean;
}
export interface AnswerEvent {
  type: "answer";
  yes: boolean;
  region: RegionId;
}
/** A visitor's later no: forget this browser's visits that are not yet a known person's. */
export interface ForgetEvent {
  type: "forget";
  visitor: string;
}
export type SiteEvent = PageEvent | AnswerEvent | ForgetEvent | AnalyticsEvent;

export function requestDrop(req: { method: string; headers: { get(name: string): string | null } }): DropReason | null {
  const ua = (req.headers.get("user-agent") ?? "").toLowerCase();
  if (!ua.trim() || BOTS.some((b) => ua.includes(b))) return "program";
  const purpose = `${req.headers.get("sec-purpose") ?? ""} ${req.headers.get("purpose") ?? ""}`.toLowerCase();
  if (purpose.includes("prefetch")) return "prefetch";
  return null;
}

/** A path segment that says who someone is (an address, a token, a long number) becomes `:id`. */
function cleanSegment(seg: string): string {
  let decoded = seg;
  try {
    decoded = decodeURIComponent(seg);
  } catch {
    // A segment that does not decode is kept as it came.
  }
  if (/@|%40/i.test(seg) || /@/.test(decoded) || looksLikeToken(decoded) || /\d{6,}/.test(decoded)) return ":id";
  return seg;
}

/** Text a database can keep: well formed (no lone surrogate) and without control characters. */
export const keepable = (s: string): string => s.toWellFormed().replace(/\uFFFD/g, "").replace(/[\u0000-\u001f\u007f]/g, "");

/** A page's path as it is counted: no query, no fragment, every segment that names someone `:id`, at most 300. */
export function cleanPath(raw: unknown): string {
  const given = typeof raw === "string" ? keepable(raw) : "";
  const path = given.split(/[?#]/)[0] ?? "";
  if (!path.startsWith("/")) return "/";
  return path.split("/").map(cleanSegment).join("/").slice(0, COLLECT_LIMITS.path) || "/";
}

/** A campaign tag as kept: the pages area's cleaning of a source, `''` for none. */
export function cleanTag(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const s = cleanSource(keepable(raw.slice(0, 200)));
  return s === "direct" && raw.trim().toLowerCase() !== "direct" ? "" : s;
}

export function cleanHost(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const host = raw.trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) && host.includes(".") ? host : "";
}

const VISITOR = /^[A-Za-z0-9]{22}$/;
const HANDLE = /^[A-Za-z0-9]{16}$/;
/** A card's words version as `wordsVersionOf` makes one: the default's, or a hash of the company's words. */
const WORDS_VERSION = /^(default-[123]|w[0-9a-f]{12})$/;
/** One of Growth's own ids in `utm_content` (a post, page, campaign, journey, form, short link or blog post): kept exactly as sent, case and all, so the visit names it. */
const GROWTH_ID = /^(cmp|jny|pst|pag|frm|shl|bpo)_[A-Za-z0-9]{16}$/;

export function readEvent(body: string): { event: SiteEvent; site: string } | { drop: "shape" } {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { drop: "shape" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { drop: "shape" };
  const o = raw as Record<string, unknown>;
  const site = typeof o.s === "string" && SITE_ID.test(o.s) ? o.s : null;
  if (!site) return { drop: "shape" };
  const region = REGIONS.includes(o.z as RegionId) ? (o.z as RegionId) : "unknown";
  if (o.t === "e" || o.t === "g") {
    const read = readAnalyticsEvent(o);
    return "drop" in read ? { drop: "shape" } : { site, event: read.event };
  }
  if (typeof o.f === "string") return VISITOR.test(o.f) ? { site, event: { type: "forget", visitor: o.f } } : { drop: "shape" };
  if (o.a === 1 || o.a === 0) return { site, event: { type: "answer", yes: o.a === 1, region } };
  if (typeof o.p !== "string") return { drop: "shape" };
  const u = Array.isArray(o.u) ? o.u : [];
  const click = CLICK_KINDS.includes(o.k as ClickKind) ? (o.k as ClickKind) : "";
  const visitor = typeof o.v === "string" && VISITOR.test(o.v) ? o.v : null;
  return {
    site,
    event: {
      type: "page",
      path: cleanPath(o.p),
      arrival: o.e === 1,
      referrer: cleanHost(o.r),
      tags: { source: cleanTag(u[0]), medium: cleanTag(u[1]), campaign: cleanTag(u[2]), content: typeof u[3] === "string" && GROWTH_ID.test(u[3]) ? u[3] : cleanTag(u[3]), term: cleanTag(u[4]) },
      click,
      clickId: click && typeof o.ci === "string" && /^[A-Za-z0-9._~-]{1,200}$/.test(o.ci) ? o.ci : null,
      visitor,
      handle: visitor && typeof o.j === "string" && HANDLE.test(o.j) ? o.j : null,
      region,
      growthPage: typeof o.g === "string" && /^pag_[A-Za-z0-9]{16}$/.test(o.g) ? o.g : null,
      again: o.x === 1,
      words: typeof o.w === "string" && WORDS_VERSION.test(o.w) ? o.w : null,
      told: visitor !== null && o.n === 1,
    },
  };
}

export interface LoggedEvent {
  at: number;
  host: string;
  path: string;
  name?: string;
}
export interface LoggedDrop {
  at: number;
  reason: DropReason;
  host: string | null;
  path: string | null;
}
interface SiteLog {
  events: LoggedEvent[];
  drops: LoggedDrop[];
}
/** Each site's log, on `globalThis` so the proxy (which answers the collector) and the app's pages read one log. */
const logs: Map<string, SiteLog> = ((globalThis as { __growthCollectorLogs?: Map<string, SiteLog> }).__growthCollectorLogs ??= new Map());

function logOf(site: string): SiteLog {
  let log = logs.get(site);
  if (!log) {
    log = { events: [], drops: [] };
    logs.set(site, log);
    if (logs.size > COLLECT_LIMITS.logSites) logs.delete(logs.keys().next().value!);
  }
  return log;
}
const keep = <T extends { at: number }>(list: T[], item: T, now: number) => {
  list.unshift(item);
  while (list.length > COLLECT_LIMITS.log || (list.length && now - list.at(-1)!.at > COLLECT_LIMITS.logMs)) list.pop();
};

export function logEvent(site: string, e: LoggedEvent): void {
  keep(logOf(site).events, e, e.at);
}
export function logDrop(site: string, d: LoggedDrop): void {
  keep(logOf(site).drops, d, d.at);
}

export function siteLog(site: string, now = Date.now()): { events: LoggedEvent[]; drops: LoggedDrop[]; foreignHosts: string[] } {
  const log = logs.get(site) ?? { events: [], drops: [] };
  const fresh = <T extends { at: number }>(list: T[]) => list.filter((x) => now - x.at <= COLLECT_LIMITS.logMs);
  const drops = fresh(log.drops);
  return { events: fresh(log.events), drops, foreignHosts: [...new Set(drops.filter((d) => d.reason === "origin" && d.host).map((d) => d.host!))] };
}

export function forgetLogs(): void {
  logs.clear();
}
