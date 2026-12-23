import { and, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { destinations, trackedSites } from "@/lib/db/schema";
import { queuePost } from "@/lib/destinations/posts";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";

/**
 * At most two a site a UTC day. A site that counts views only keeps no visit rows, so it is not alerted. A tool's
 * pointing it at a channel is refused while the hold is on.
 */

export interface SpikeAlert {
  on: boolean;
  times: number;
  atLeast: number;
  destinationId: string | null;
}
export const SPIKE_DEFAULT: SpikeAlert = { on: false, times: 3, atLeast: 50, destinationId: null };
export const SPIKE_LIMITS = { times: [2, 10], atLeast: [20, 10_000], perDay: 2, everyMs: 10 * 60_000 } as const;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export const spikeOf = (raw: unknown): SpikeAlert => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { on: r.on === true, times: Number(r.times ?? SPIKE_DEFAULT.times), atLeast: Number(r.atLeast ?? SPIKE_DEFAULT.atLeast), destinationId: typeof r.destinationId === "string" ? r.destinationId : null };
};

export const isSpike = (views: number, usual: number, a: Pick<SpikeAlert, "times" | "atLeast">): boolean => views >= a.atLeast && views > a.times * usual;

export async function readSpikeAlert(dbx: DbOrTx, raw: unknown, was: SpikeAlert): Promise<Refused | SpikeAlert> {
  if (!raw || typeof raw !== "object") return { error: "spike_alert is an object: on, times, at_least, destination_id." };
  const r = raw as Record<string, unknown>;
  const next = { ...was };
  if (r.on !== undefined) next.on = r.on === true || r.on === "true" || r.on === "on";
  if (r.times !== undefined) next.times = Number(r.times);
  if (r.at_least !== undefined) next.atLeast = Number(r.at_least);
  if (!Number.isInteger(next.times) || next.times < SPIKE_LIMITS.times[0] || next.times > SPIKE_LIMITS.times[1]) return { error: "times is 2 to 10: how many times the hour's usual views count as a jump." };
  if (!Number.isInteger(next.atLeast) || next.atLeast < SPIKE_LIMITS.atLeast[0] || next.atLeast > SPIKE_LIMITS.atLeast[1]) return { error: "at_least is 20 to 10,000 page views in the hour." };
  if (r.destination_id !== undefined) {
    const id = typeof r.destination_id === "string" ? r.destination_id.trim() : "";
    next.destinationId = null;
    if (id) {
      const [d] = await dbx.select({ id: destinations.id }).from(destinations).where(eq(destinations.id, id)).limit(1);
      if (!d) return { error: `There is no destination ${id}. list_destinations names each one.` };
      next.destinationId = d.id;
    }
  }
  return next;
}

export const SPIKE_HELD = "While the hold is on, a tool cannot point a site's traffic alert at a channel: a person does it on Settings, Websites.";

export const spikePostsMore = (was: SpikeAlert, next: SpikeAlert): boolean => next.on && next.destinationId !== null && (!was.on || was.destinationId !== next.destinationId);

/** Never held: a tool's goes through `updateTrackedSite`. */
export async function setSpikeAlert(db: Db, by: User, siteId: string, raw: unknown): Promise<Refused | SpikeAlert> {
  if (!canManage(by)) return { error: `Only a person who can manage ${HEAD.place} sets a site's traffic alert.` };
  return db.transaction(async (tx) => {
    const [site] = await tx.select({ id: trackedSites.id, spike: trackedSites.spikeAlert }).from(trackedSites).where(eq(trackedSites.id, siteId)).for("update").limit(1);
    if (!site) return { error: `There is no tracked site ${siteId}. list_tracked_sites names each one.` };
    const next = await readSpikeAlert(tx, raw, spikeOf(site.spike));
    if ("error" in next) return next;
    await tx.update(trackedSites).set({ spikeAlert: next as unknown as Record<string, unknown> }).where(eq(trackedSites.id, siteId));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.alert_changed", targetType: "tracked_site", targetId: siteId });
    return next;
  });
}

export async function hourViews(dbx: DbOrTx, siteId: string, end: Date): Promise<{ views: number; usual: number }> {
  // A visit's pages are counted at its start: an hour's views are the pages of the visits that began in it.
  const [row] = await dbx.execute<{ views: number; past: number }>(sql`
    SELECT
      coalesce(sum(pages) FILTER (WHERE started_at >= ${new Date(end.getTime() - HOUR).toISOString()}::timestamptz), 0)::int AS views,
      coalesce(sum(pages) FILTER (WHERE started_at < ${new Date(end.getTime() - DAY + HOUR).toISOString()}::timestamptz
        AND extract(epoch FROM (${end.toISOString()}::timestamptz - started_at))::bigint % 86400 < 3600), 0)::int AS past
    FROM site_visit_rows
    WHERE site_id = ${siteId} AND started_at >= ${new Date(end.getTime() - 28 * DAY - HOUR).toISOString()}::timestamptz AND started_at < ${end.toISOString()}::timestamptz`);
  return { views: Number(row?.views ?? 0), usual: Number(row?.past ?? 0) / 28 };
}

export async function runTrafficAlerts(db: Db, now = new Date()): Promise<number> {
  const sites = await db.select().from(trackedSites).where(and(isNull(trackedSites.archivedAt), sql`${trackedSites.spikeAlert} ->> 'on' = 'true'`));
  const day = now.toISOString().slice(0, 10);
  let told = 0;
  for (const site of sites) {
    if (site.viewsOnly) continue;
    const a = spikeOf(site.spikeAlert);
    const today = site.spikeAlertedAt.filter((t) => t.toISOString().slice(0, 10) === day);
    // Never twice for the same hour.
    if (today.length >= SPIKE_LIMITS.perDay || today.some((t) => now.getTime() - t.getTime() < HOUR)) continue;
    const { views, usual } = await hourViews(db, site.id, now);
    if (!isSpike(views, usual, a)) continue;
    const times = usual > 0 ? Math.round((views / usual) * 10) / 10 : null;
    const title = `${site.name} is busy: ${views.toLocaleString("en-GB")} page views in the last hour`;
    const body = times !== null ? `That is ${times} times the usual for this hour over the last four weeks.` : "The usual for this hour over the last four weeks is next to none.";
    await db.transaction(async (tx) => {
      await tx.update(trackedSites).set({ spikeAlertedAt: [...today, now] }).where(eq(trackedSites.id, site.id));
      await tellManagers(tx, { topic: "traffic", tone: "accent", title, body, href: `/results/website?site=${encodeURIComponent(site.id)}&period=today`, groupKey: `traffic:${site.id}:${now.toISOString().slice(0, 13)}` });
      if (a.destinationId) {
        const company = await companyName(tx);
        await queuePost(tx, { destinationId: a.destinationId, source: "website_alert", eventType: "growth.website.spike", summary: title, message: { lines: [title, body], link: { label: "Open Website", url: `${env().BASE_URL}/results/website?site=${encodeURIComponent(site.id)}&period=today` }, footer: `${company}, website traffic`, data: { site: site.name, views, usual: Math.round(usual) } } }, now);
      }
    });
    told++;
  }
  return told;
}

export async function runTrafficAlertsJob(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await runTrafficAlerts(db, now).catch((err: unknown) => console.error("analytics: traffic alerts failed", err));
  await enqueueNextRun(db, "analytics.traffic_alerts", jobId, new Date(now.getTime() + SPIKE_LIMITS.everyMs));
}

export async function enqueueTrafficAlertsOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "analytics.traffic_alerts", `analytics.traffic_alerts:boot:${new Date().toISOString().slice(0, 13)}`);
}
