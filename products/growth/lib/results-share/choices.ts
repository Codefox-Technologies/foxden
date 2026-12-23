import { asc, isNull } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { trackedSites } from "@/lib/db/schema";
import { listReports } from "@/lib/reports/reports";
import { rideOf } from "@/lib/reports/riders";
import type { ShareRow } from "./shares";
import { SHARE_SECTIONS } from "./words";

type Option = { value: string; label: string };

export async function shareChoices(dbx: DbOrTx, viewer: User): Promise<{ sites: Option[]; revenue: boolean; reports: Option[] }> {
  const [sites, saved] = await Promise.all([
    dbx.select({ id: trackedSites.id, name: trackedSites.name }).from(trackedSites).where(isNull(trackedSites.archivedAt)).orderBy(asc(trackedSites.name)),
    listReports(dbx, viewer),
  ]);
  const manager = canManage(viewer);
  return {
    sites: [{ value: "all", label: "Every site" }, ...sites.map((s) => ({ value: s.id, label: s.name }))],
    revenue: manager,
    // None naming people; revenue and ads for a manager.
    reports: saved.filter((r) => {
      const ride = rideOf(r);
      return !ride.names && (!ride.manager || manager);
    }).map((r) => ({ value: r.id, label: r.name })),
  };
}

export const shareDefaultsOf = (s: ShareRow) => ({
  name: s.name,
  site: s.siteId ?? "all",
  sections: s.sections.filter((x) => (SHARE_SECTIONS as readonly string[]).includes(x)),
  periods: [...s.periods],
  foldSmall: s.foldSmall,
  embed: s.embed,
  reports: [...s.reportIds],
});

export const newShareDefaults = (name: string, sections: string[], opts: { site?: string | null; reports?: string[] } = {}) => ({
  reports: opts.reports ?? [],
  name,
  site: opts.site ?? "all",
  sections,
  periods: ["30d", "90d"],
  foldSmall: false,
  embed: false,
});
