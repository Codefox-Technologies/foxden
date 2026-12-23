import { and, eq, gte, isNull, lt, ne, or, sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { siteDropDays, trackedSites } from "@/lib/db/schema";
import type { DropReason } from "@/lib/db/schema/revenue";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { utcDay } from "@/lib/pages/visits";
import { siteLog } from "./collect";
import { HEAD } from "@/lib/brand/head";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { hostsNoSiteLists, sitesListingHosts } from "@/lib/sites/sites";
import type { TrackedSiteRow } from "./sites";
import { ON_YOUR_SITE_WORDS } from "./words";

export const QUIET_DAYS = 3;

/** Counting starts only on the addresses a live site on On your site lists, so the ones none lists are named. */
export async function trackedSiteSays(dbx: DbOrTx, site: Pick<TrackedSiteRow, "mode" | "askedMode" | "hosts" | "askedHosts">): Promise<string> {
  const startsCounting = Boolean(site.askedMode) && site.mode === "off";
  if (!startsCounting) return RELEASE_SAYS.trackedSite(false);
  const hosts = [...site.hosts, ...site.askedHosts.filter((h) => !site.hosts.includes(h))];
  const uncounted = await hostsNoSiteLists(dbx, hosts);
  return RELEASE_SAYS.trackedSite(true, uncounted, uncounted.length === hosts.length);
}
const HOUR = 3_600_000;

export const DROP_WORDS: Readonly<Record<DropReason, string>> = {
  off: "The site is off or archived, or no longer collects that",
  origin: "Sent from an address that is not the site's",
  program: "A program, not a browser",
  prefetch: "A prefetch, not a visit",
  limit: "Too many from one address in a minute",
  busy: "The server was too busy",
  shape: `Not an event ${HEAD.name} reads`,
  remember: "Counted, not remembered: the day's new remembered browsers from that address, or for the site, were reached",
  estimate_full: "Counted as a page view only: the server held as many visitors as it can for one day",
  names: "Over 300 action names today; the rest are counted as other",
  props: "A property past an action's fifth, or past the day's 500, was not kept",
  busy_events: "An action, not counted: the server was too busy",
  busy_engagement: "A time-on-page report, not counted: the server was too busy",
};

export interface SiteHealth {
  lastHeardAt: Date | null;
  lastHeardHost: string | null;
  quiet: boolean;
  events: Array<{ at: Date; host: string; path: string; name?: string }>;
  drops: Array<{ at: Date; reason: DropReason; words: string; path: string | null }>;
  foreignHosts: string[];
  dropsByReason: Array<{ reason: DropReason; words: string; dropped: number }>;
  busyYesterday: number;
  onYourSite: Array<{ host: string; sites: Array<{ id: string; name: string; live: boolean }> }>;
  missing: string[];
  busyActionsYesterday: number;
  busyReportsYesterday: number;
}

export async function siteHealth(dbx: DbOrTx, site: typeof trackedSites.$inferSelect, now = new Date()): Promise<SiteHealth> {
  const week = utcDay(new Date(now.getTime() - 7 * 24 * HOUR));
  const yesterday = utcDay(new Date(now.getTime() - 24 * HOUR));
  const rows = await dbx
    .select({ reason: siteDropDays.reason, day: siteDropDays.day, dropped: siteDropDays.dropped })
    .from(siteDropDays)
    .where(and(eq(siteDropDays.siteId, site.id), gte(siteDropDays.day, week)));
  const by = new Map<DropReason, number>();
  for (const r of rows) by.set(r.reason, (by.get(r.reason) ?? 0) + r.dropped);
  const log = siteLog(site.id, now.getTime());
  const onYourSite = await sitesListingHosts(dbx, site.hosts);
  return {
    lastHeardAt: site.lastHeardAt,
    lastHeardHost: site.lastHeardHost,
    quiet: site.mode !== "off" && !site.archivedAt && (site.lastHeardAt ? now.getTime() - site.lastHeardAt.getTime() > QUIET_DAYS * 24 * HOUR : now.getTime() - site.createdAt.getTime() > QUIET_DAYS * 24 * HOUR),
    events: log.events.map((e) => ({ at: new Date(e.at), host: e.host, path: e.path, ...(e.name ? { name: e.name } : {}) })),
    drops: log.drops.map((d) => ({ at: new Date(d.at), reason: d.reason, words: DROP_WORDS[d.reason], path: d.path })),
    foreignHosts: log.foreignHosts,
    dropsByReason: [...by.entries()].sort((a, b) => b[1] - a[1]).map(([reason, dropped]) => ({ reason, words: DROP_WORDS[reason], dropped })),
    busyYesterday: rows.filter((r) => r.reason === "busy" && r.day === yesterday).reduce((a, r) => a + r.dropped, 0),
    onYourSite,
    missing: onYourSite.filter((h) => !h.sites.some((s) => s.live)).map((h) => h.host),
    busyActionsYesterday: rows.filter((r) => r.reason === "busy_events" && r.day === yesterday).reduce((a, r) => a + r.dropped, 0),
    busyReportsYesterday: rows.filter((r) => r.reason === "busy_engagement" && r.day === yesterday).reduce((a, r) => a + r.dropped, 0),
  };
}

export async function runSiteHealth(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await enqueueNextRun(db, "revenue.site_health", jobId, new Date(now.getTime() + HOUR));
  // Once per silence: the sites whose third day without a sound ended within the last hour.
  const quietSince = new Date(now.getTime() - QUIET_DAYS * 24 * HOUR);
  const hourBefore = new Date(quietSince.getTime() - HOUR);
  const quiet = await db
    .select({ id: trackedSites.id, name: trackedSites.name, host: sql<string>`${trackedSites.hosts}[1]`, hosts: trackedSites.hosts })
    .from(trackedSites)
    .where(
      and(
        isNull(trackedSites.archivedAt),
        ne(trackedSites.mode, "off"),
        or(and(lt(trackedSites.lastHeardAt, quietSince), gte(trackedSites.lastHeardAt, hourBefore)), and(isNull(trackedSites.lastHeardAt), lt(trackedSites.createdAt, quietSince), gte(trackedSites.createdAt, hourBefore))),
      ),
    );
  for (const s of quiet) {
    await tellManagers(db, {
      topic: "trouble",
      tone: "warning",
      title: `Nothing heard from ${s.host} for ${QUIET_DAYS} days`,
      body: `${ON_YOUR_SITE_WORDS.quiet(await hostsNoSiteLists(db, s.hosts))} Check it is working on the site's page.`,
      href: `/settings/tracking/${s.id}`,
      groupKey: `tracked_site_quiet:${s.id}:${utcDay(quietSince)}`,
    });
  }
  // Once a day, in its first hour: yesterday's events not counted under load.
  if (now.getUTCHours() !== 0) return;
  const yesterday = utcDay(new Date(now.getTime() - 24 * HOUR));
  const busy = await db
    .select({ id: siteDropDays.siteId, name: trackedSites.name, dropped: siteDropDays.dropped })
    .from(siteDropDays)
    .innerJoin(trackedSites, eq(trackedSites.id, siteDropDays.siteId))
    .where(and(eq(siteDropDays.day, yesterday), eq(siteDropDays.reason, "busy")));
  for (const b of busy) {
    await tellManagers(db, {
      topic: "trouble",
      tone: "warning",
      title: `${b.dropped.toLocaleString("en-GB")} events on ${b.name} were not counted yesterday: the server was too busy`,
      href: `/settings/tracking/${b.id}`,
      groupKey: `tracked_site_busy:${b.id}:${yesterday}`,
    });
  }
}

export async function enqueueSiteHealthOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "revenue.site_health", `revenue.site_health:boot:${new Date().toISOString().slice(0, 16)}`);
}
