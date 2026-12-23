import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { sql } from "drizzle-orm";
import { analyticsSettingsNow } from "@/lib/analytics/settings";
import { placeOf } from "@/lib/analytics/geo";
import { countSurfacePlace, countSurfaceVisit } from "@/lib/analytics/surface-visits";
import type { Db } from "@/lib/db/client";

/**
 * A count per page, per UTC day, per source, and nothing about who opened it: no cookie, nothing stored on the
 * visitor's device, no identifier. The browser string is read only to leave out programs, and the address only for
 * the per-minute limit, in memory. Unless Settings, Websites says count views only, a view also counts its visitor
 * for the day by a code never kept. An IPv6 address is held to its /64, and every /64 to its /48, so a network cannot
 * walk round the limit by changing addresses.
 */

export const BOTS = [
  "bot",
  "crawl",
  "spider",
  "slurp",
  "preview",
  "facebookexternalhit",
  "embedly",
  "whatsapp",
  "slackbot",
  "discordbot",
  "twitterbot",
  "linkedinbot",
  "skypeuripreview",
  "headless",
  "lighthouse",
  "pingdom",
  "uptime",
  "curl",
  "wget",
  "python-requests",
  "go-http-client",
] as const;

export const VISIT_LIMITS = { count: { max: 60, windowMs: 60_000 }, network: { max: 120, windowMs: 60_000 }, sourcesPerDay: 50 } as const;

/** The 16-bit groups of an IPv6 address, expanded (`::` filled), or null when it is not one. */
function ipv6Groups(ip: string): string[] | null {
  const bare = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!bare.includes(":") || /^::ffff:\d+\.\d+\.\d+\.\d+$/.test(bare)) return null;
  const [head, tail] = bare.split("::");
  const a = head ? head.split(":") : [];
  const b = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  if (tail === undefined && a.length !== 8) return null;
  const groups = [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
  return groups.length === 8 && groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map((g) => g.replace(/^0+(?=.)/, "")) : null;
}

/** An IPv4-mapped IPv6 address counts as its IPv4. */
export function visitorKeys(ip: string | null): Array<{ key: string; limit: { max: number; windowMs: number } }> {
  const groups = ip ? ipv6Groups(ip) : null;
  if (!groups) return [{ key: (ip ?? "unknown").replace(/^::ffff:/i, ""), limit: VISIT_LIMITS.count }];
  return [
    { key: `${groups.slice(0, 4).join(":")}::/64`, limit: VISIT_LIMITS.count },
    { key: `${groups.slice(0, 3).join(":")}::/48`, limit: VISIT_LIMITS.network },
  ];
}

export function visitorMayCount(bucket: string, ip: string | null): boolean {
  let ok = true;
  for (const { key, limit } of visitorKeys(ip)) if (!rateLimitInfo(bucket, key, limit).ok) ok = false;
  return ok;
}

export function countable(req: { method: string; headers: { get(name: string): string | null } }, opts: { signedInHere: boolean }): boolean {
  if (req.method !== "GET") return false;
  const ua = (req.headers.get("user-agent") ?? "").toLowerCase();
  if (!ua.trim()) return false;
  if (BOTS.some((b) => ua.includes(b))) return false;
  const purpose = `${req.headers.get("sec-purpose") ?? ""} ${req.headers.get("purpose") ?? ""}`.toLowerCase();
  if (purpose.includes("prefetch")) return false;
  return !opts.signedInHere;
}

/** A run of 16 hex digits or more, or of 24 letters and digits mixed: a token or a hash, never a source's name. */
export function looksLikeToken(raw: string): boolean {
  for (const run of raw.match(/[A-Za-z0-9_-]{16,}/g) ?? []) {
    if (/\d/.test(run) && /^[0-9a-f]+$/i.test(run)) return true;
    if (run.length >= 24 && /\d/.test(run) && /[A-Za-z]/.test(run)) return true;
  }
  return false;
}

/** A source as kept: lower case, every run outside `[a-z0-9._-]` one hyphen, trimmed, at most 60; "" is direct. */
export function cleanSource(raw: string): string {
  // What a mailer or a person might put in a tag that says who they are: an address, or a long run of hex or base64 (a
  // token, a hash of an address). Never kept: it says direct.
  if (/@|%40/i.test(raw) || looksLikeToken(raw)) return "direct";
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 60)
    .replace(/[-._]+$/, "");
  return /^[a-z0-9]/.test(s) ? s : "direct";
}

export function sourceOf(url: URL, referer: string | null, ownHosts: readonly string[]): string {
  const tag = url.searchParams.get("utm_source");
  if (tag !== null && tag.trim()) return cleanSource(tag);
  if (referer) {
    try {
      const host = new URL(referer).hostname.toLowerCase().replace(/^www\./, "");
      if (host && !ownHosts.map((h) => h.toLowerCase().replace(/:\d+$/, "").replace(/^www\./, "")).includes(host)) return cleanSource(host);
    } catch {
    }
  }
  return "direct";
}

const sourcesToday = new Map<string, { day: string; seen: Set<string> }>();
export function boundedSource(pageId: string, day: string, source: string): string {
  let entry = sourcesToday.get(pageId);
  if (!entry || entry.day !== day) {
    entry = { day, seen: new Set() };
    sourcesToday.set(pageId, entry);
    if (sourcesToday.size > 5_000) sourcesToday.delete(sourcesToday.keys().next().value!);
  }
  if (entry.seen.has(source)) return source;
  if (entry.seen.size >= VISIT_LIMITS.sourcesPerDay) return "other";
  entry.seen.add(source);
  return source;
}

export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

export async function countView(db: Db, input: { pageId: string; req: Request; ip: string | null; signedInHere: boolean; ownHosts: readonly string[]; now?: Date }): Promise<boolean> {
  if (!countable(input.req, { signedInHere: input.signedInHere })) return false;
  if (!visitorMayCount("growth-page-view", input.ip)) return false;
  const now = input.now ?? new Date();
  const day = utcDay(now);
  const source = boundedSource(input.pageId, day, sourceOf(new URL(input.req.url), input.req.headers.get("referer"), input.ownHosts));
  await db.execute(sql`
    INSERT INTO page_visits (page_id, day, source, views) VALUES (${input.pageId}, ${day}, ${source}, 1)
    ON CONFLICT (page_id, day, source) DO UPDATE SET views = page_visits.views + 1`);
  const counting = await analyticsSettingsNow(db);
  const place = counting.pagesNoCountries ? null : await placeOf(input.ip, { regions: false });
  if (!counting.pagesViewsOnly) {
    await countSurfaceVisit(db, { kind: "page", host: hostOf(input.req), item: input.pageId, ip: input.ip, browser: input.req.headers.get("user-agent") ?? "", now, place });
  } else if (place) await countSurfacePlace(db, { kind: "page", item: input.pageId, now, place });
  return true;
}

export const hostOf = (req: Request): string => (req.headers.get("host") ?? new URL(req.url).host).toLowerCase();

const pending = new Set<Promise<unknown>>();
export function countAfter(run: () => Promise<unknown>, later: (fn: () => Promise<void>) => void): void {
  const go = async () => {
    const p = run().catch((err) => console.error("[pages] a view was not counted:", err instanceof Error ? err.message : err));
    pending.add(p);
    await p;
    pending.delete(p);
  };
  try {
    later(go);
  } catch {
    void go();
  }
}

export async function viewsSettled(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
