import { and, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { shortLinkClickParts } from "@/lib/db/schema";
import type { ResultDays } from "./results";
import { cleanSource, utcDay } from "./visits";

/**
 * The parts are counted apart, so no row joins a referrer to a device, and each is reduced to one word at once:
 * nothing about who clicked is kept (no address, no browser string, no finer time than a day).
 */

export type LinkPart = "from" | "device" | "via" | "country";
export type Device = "phone" | "tablet" | "computer" | "unknown";

/** At most this many different referring hosts for one link in one day; past it, `other`. */
export const FROM_HOSTS_A_DAY = 50;

/** The browser string is read for this word alone and dropped here. An iPad's desktop string reads as a computer. */
export function deviceOf(headers: { get(name: string): string | null }): Device {
  const hint = headers.get("sec-ch-ua-mobile")?.trim();
  const ua = headers.get("user-agent") ?? "";
  if (hint === "?1") return "phone";
  if (!ua.trim()) return "unknown";
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return "tablet";
  if (hint === "?0") return "computer";
  if (/Mobi|iPhone|Android/i.test(ua)) return "phone";
  return "computer";
}

/** The host alone, no path and no query; one that looks like an address or a token is `none`. */
export function refererHost(referer: string | null): string {
  if (!referer) return "none";
  let host: string;
  try {
    host = new URL(referer).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    return "none";
  }
  if (!host) return "none";
  const clean = cleanSource(host);
  return clean === "direct" ? "none" : clean;
}

const seen = new Map<string, Set<string>>();
export function forgetLinkHosts(): void {
  seen.clear();
}

export function fromOf(referer: string | null, linkId: string, day: string): string {
  const host = refererHost(referer);
  if (host === "none") return host;
  const key = `${linkId}:${day}`;
  let hosts = seen.get(key);
  if (!hosts) {
    // A new day for this link: yesterday's set is no longer needed.
    for (const k of seen.keys()) if (k.startsWith(`${linkId}:`)) seen.delete(k);
    hosts = new Set();
    seen.set(key, hosts);
    if (seen.size > 5_000) seen.delete(seen.keys().next().value!);
  }
  if (hosts.has(host)) return host;
  if (hosts.size >= FROM_HOSTS_A_DAY) return "other";
  hosts.add(host);
  return host;
}

/** `country` is null where the link does not look it up. */
export async function countParts(db: DbOrTx, linkId: string, day: string, parts: { from: string; device: Device; via: "qr" | "link"; country?: string | null }): Promise<void> {
  const country = parts.country === undefined || parts.country === null ? sql`` : sql`, (${linkId}, ${day}, 'country', ${parts.country || "unknown"}, 1)`;
  await db.execute(sql`
    INSERT INTO short_link_click_parts (link_id, day, part, value, clicks)
    VALUES (${linkId}, ${day}, 'from', ${parts.from}, 1), (${linkId}, ${day}, 'device', ${parts.device}, 1), (${linkId}, ${day}, 'via', ${parts.via}, 1)${country}
    ON CONFLICT (link_id, day, part, value) DO UPDATE SET clicks = short_link_click_parts.clicks + 1`);
}

export interface LinkParts {
  from: Array<{ value: string; clicks: number }>;
  devices: Array<{ value: Device; clicks: number }>;
  via: Array<{ value: "qr" | "link"; clicks: number }>;
  countries: Array<{ value: string; clicks: number }>;
}

export async function linkParts(dbx: DbOrTx, linkId: string, days: ResultDays, now = new Date()): Promise<LinkParts> {
  const from = utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - (days - 1) * 86_400_000));
  const rows = await dbx
    .select({ part: shortLinkClickParts.part, value: shortLinkClickParts.value, clicks: sql<number>`sum(${shortLinkClickParts.clicks})::int` })
    .from(shortLinkClickParts)
    .where(and(eq(shortLinkClickParts.linkId, linkId), gte(shortLinkClickParts.day, from)))
    .groupBy(shortLinkClickParts.part, shortLinkClickParts.value);
  const of = <T extends string>(part: LinkPart) =>
    rows
      .filter((r) => r.part === part)
      .map((r) => ({ value: r.value as T, clicks: r.clicks }))
      .sort((a, b) => b.clicks - a.clicks || a.value.localeCompare(b.value));
  return { from: of<string>("from"), devices: of<Device>("device"), via: of<"qr" | "link">("via"), countries: of<string>("country") };
}
