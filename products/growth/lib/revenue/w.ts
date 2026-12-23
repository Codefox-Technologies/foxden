import { analyticsMayCount } from "@/lib/analytics/collect";
import { deviceOf } from "@/lib/analytics/device";
import { lookupPlace } from "@/lib/analytics/geo";
import { addressBucket, daySalt, saltHeld, visitorCode } from "@/lib/analytics/visitor-code";
import { clientIp } from "@/lib/auth/request-guard";
import { utcDay, visitorKeys, visitorMayCount } from "@/lib/pages/visits";
import type { WAnswer } from "@/lib/public/w";
import { accept, countDrop, shedKindOf, shedReason, wouldShed } from "./buffer";
import { COLLECT_LIMITS, readEvent, requestDrop, SITE_ID } from "./collect";
import { originHost, sitesHeld, sitesNow } from "./module";

/**
 * It answers 204 at once, before any database work, whatever happened, so a page learns nothing from it. The address
 * and the browser string are read only for the checks here and for a page's visitor code, and never kept. CORS is
 * sent only to the site's own addresses, and only because a `fetch` fallback needs it.
 */

function answer(req: Request, site: string): Response {
  const headers: Record<string, string> = { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" };
  const host = originHost(req.headers.get("origin"));
  const held = sitesHeld();
  if (host && held?.byId.get(site)?.hosts.includes(host)) {
    headers["access-control-allow-origin"] = req.headers.get("origin")!;
    headers["access-control-allow-methods"] = "POST";
    headers["access-control-allow-headers"] = "content-type";
    headers.vary = "origin";
  }
  return new Response(null, { status: 204, headers });
}

async function capped(req: Request, limit: number): Promise<string | null> {
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (Number.isFinite(length) && length > limit) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const fromHost = (req: Request) => originHost(req.headers.get("origin")) ?? originHost(req.headers.get("referer"));

export const revenueW: WAnswer = async (req, rest) => {
  const site = rest.length === 1 ? rest[0]! : "";
  if (!SITE_ID.test(site)) return null;
  if (req.method === "OPTIONS") return answer(req, site);
  if (req.method !== "POST") return null;
  // Begin reading the sites held in memory for the next request, without waiting on it. A site that is not one is
  // answered alike and leaves no trace (its drops and log would push out real sites').
  const held = sitesHeld();
  if (!held) void sitesNow().catch(() => {});
  else if (!held.byId.has(site)) return answer(req, site);
  const now = Date.now();
  const host = fromHost(req);
  const early = requestDrop(req);
  const body = await capped(req, COLLECT_LIMITS.body).catch(() => null);
  if (early) {
    countDrop(site, early, { host, path: null }, now);
    return answer(req, site);
  }
  if (body === null) {
    countDrop(site, "shape", { host, path: null }, now);
    return answer(req, site);
  }
  const read = readEvent(body);
  if ("drop" in read || read.site !== site) {
    countDrop(site, "shape", { host, path: null }, now);
    return answer(req, site);
  }
  const e = read.event;
  const path = "path" in e ? e.path : null;
  const analytics = e.type === "action" || e.type === "engagement";
  if (!(analytics ? analyticsMayCount(clientIp(req) ?? null) : visitorMayCount("revenue.collect", clientIp(req) ?? null))) {
    countDrop(site, "limit", { host, path }, now);
    return answer(req, site);
  }
  // A shed event is counted busy (by its kind) before any code is made, so a burst costs no hashing.
  const kind = shedKindOf(e);
  if (wouldShed(kind)) {
    countDrop(site, shedReason(kind), { host, path }, now);
    return answer(req, site);
  }
  const bucket = visitorKeys(clientIp(req) ?? null)[0]?.key;
  const counted = e.type === "page" && !e.growthPage && !e.again;
  // The site as held (read now if the 30-second copy has lapsed, so a site that never looks up countries is known
  // before its visitor's address could reach the lookup).
  const row = counted || analytics ? (sitesHeld() ?? (await sitesNow().catch(() => null)))?.byId.get(site) : undefined;
  accept({
    site,
    event: e,
    host,
    at: now,
    who: bucket ? addressBucket(bucket) : null,
    // A page's code makes the visitor estimate; an action's and a report's find the visit it opened.
    code: (counted || analytics) && !row?.viewsOnly ? await codeOf(req, site, now) : null,
    // Countries are looked up in memory and the address dropped; never for a site that says no.
    ...(counted && row && !row.noCountries ? { place: lookupPlace(clientIp(req) ?? null, { regions: row.regions }) } : {}),
    // Three words from the browser string, which goes no further.
    ...(counted ? { device: deviceOf(req.headers.get("user-agent")) } : {}),
  });
  return answer(req, site);
};

/**
 * Made here from the address and the browser string, which go no further. None when the day's salt cannot be read
 * (the page is then a view alone).
 */
async function codeOf(req: Request, site: string, now: number): Promise<string | null> {
  try {
    const at = new Date(now);
    const salt = saltHeld(utcDay(at)) ?? (await daySalt(at));
    return visitorCode(salt, site, clientIp(req) ?? "", req.headers.get("user-agent") ?? "");
  } catch (err) {
    console.error("analytics: the day's salt could not be read; a page is counted as a view alone", err instanceof Error ? err.message : err);
    return null;
  }
}
