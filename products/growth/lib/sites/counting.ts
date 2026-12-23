import { and, asc, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { trackedSites } from "@/lib/db/schema";
import { originHost } from "@/lib/revenue/module";
import { addTrackedSite, updateTrackedSite, type TrackedSiteRow } from "@/lib/revenue/sites";
import { getSite, type SiteRow } from "./sites";
import { SITE_REFUSE } from "./words";

/**
 * A website is added once, here: whether the visits on its addresses are counted, and starting that. What is counted and
 * who is asked first stay Site tracking's (`lib/revenue/sites.ts`), which matches a website by its addresses.
 */

export interface SiteCounting {
  /** The tracked sites holding one of its addresses, archived ones left out. */
  tracked: TrackedSiteRow[];
  /** Its addresses no tracked site holds, or has been asked to hold. */
  uncounted: string[];
}

export async function siteCounting(dbx: DbOrTx, site: Pick<SiteRow, "origins">): Promise<SiteCounting> {
  const hosts = [...new Set(site.origins.flatMap((o) => originHost(o) ?? []))];
  const tracked = await dbx
    .select()
    .from(trackedSites)
    .where(and(isNull(trackedSites.archivedAt), sql`(${trackedSites.hosts} || ${trackedSites.askedHosts}) && ${sql.param(hosts)}::text[]`))
    .orderBy(asc(trackedSites.createdAt));
  const held = new Set(tracked.flatMap((t) => [...t.hosts, ...t.askedHosts]));
  return { tracked, uncounted: hosts.filter((h) => !held.has(h)) };
}

/** Count the visits on a site's addresses, by a person's press: the tracked site it has takes the addresses it lacks, else one is added. */
export async function countSiteVisits(db: Db, by: User, id: string): Promise<Refused | TrackedSiteRow> {
  const site = await getSite(db, id);
  if (!site || site.archivedAt) return { error: site ? SITE_REFUSE.archived : SITE_REFUSE.notFound };
  const { tracked, uncounted } = await siteCounting(db, site);
  const [first] = tracked;
  if (first && !uncounted.length) return first;
  return first ? updateTrackedSite(db, by, first.id, { hosts: [...first.hosts, ...uncounted] }, "screen") : addTrackedSite(db, by, { name: site.name, hosts: uncounted }, "screen");
}
