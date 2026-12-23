import { sql } from "drizzle-orm";
import { studioHousekeeping } from "@/lib/studio/housekeeping";
import { socialHousekeeping } from "@/lib/social/housekeeping";
import { listeningHousekeeping } from "@/lib/listening/housekeeping";
import { revenueHousekeeping } from "@/lib/revenue/housekeeping";
import { blogHousekeeping } from "@/lib/blog/housekeeping";
import { paidHousekeeping } from "@/lib/paid/housekeeping";
import { deliveryHousekeeping } from "@/lib/delivery/housekeeping";
import { journeysHousekeeping } from "@/lib/journeys/housekeeping";
import { analyticsHousekeeping } from "@/lib/analytics/housekeeping";
import { scoringHousekeeping } from "@/lib/scoring/housekeeping";
import { outboundHousekeeping } from "@/lib/outbound/housekeeping";
import { complianceHousekeeping } from "@/lib/compliance/housekeeping";
import { feedbackHousekeeping } from "@/lib/feedback/housekeeping";
import { outgoingEventsHousekeeping } from "@/lib/outgoing-events/housekeeping";
import { reportsHousekeeping } from "@/lib/reports/housekeeping";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { pruneDestinationPosts } from "@/lib/destinations/posts";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";

/**
 * Housekeeping, once a day: old data with no person in it. Finished jobs go after 14 days and read notices after 90,
 * a batch at a time so a first run never holds a long lock. Each area's own sweep runs in its own try, so one that
 * fails stops none of the others. Queued, running, failed and given-up jobs are never touched. A period that limits
 * personal data is a setting; these are constants.
 */

export interface Housekeeping {
  name: string;
  run(db: Db, now: Date): Promise<number>;
}

export const DONE_JOBS_KEPT_DAYS = 14;
export const READ_NOTICES_KEPT_DAYS = 90;
const BATCH = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const AREA_HOUSEKEEPING: Readonly<
  Record<"studio" | "social" | "listening" | "revenue" | "blog" | "paid" | "delivery" | "journeys" | "analytics" | "scoring" | "outbound" | "compliance" | "feedback" | "reports" | "outgoing-events", readonly Housekeeping[]>
> = {
  studio: studioHousekeeping,
  social: socialHousekeeping,
  listening: listeningHousekeeping,
  revenue: revenueHousekeeping,
  blog: blogHousekeeping,
  paid: paidHousekeeping,
  delivery: deliveryHousekeeping,
  journeys: journeysHousekeeping,
  analytics: analyticsHousekeeping,
  scoring: scoringHousekeeping,
  outbound: outboundHousekeeping,
  compliance: complianceHousekeeping,
  feedback: feedbackHousekeeping,
  reports: reportsHousekeeping,
  "outgoing-events": outgoingEventsHousekeeping,
};

export async function enqueueHousekeepingOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "housekeeping.daily", `housekeeping.daily:boot:${new Date().toISOString().slice(0, 10)}`);
}

async function drain(db: Db, table: "job_outbox" | "inbox_notices", where: ReturnType<typeof sql>): Promise<number> {
  let total = 0;
  for (;;) {
    const gone = (await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE id IN (SELECT id FROM ${sql.identifier(table)} WHERE ${where} LIMIT ${BATCH}) RETURNING id`)) as unknown as unknown[];
    total += gone.length;
    if (gone.length < BATCH) return total;
  }
}

export function pruneDoneJobs(db: Db, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - DONE_JOBS_KEPT_DAYS * DAY_MS).toISOString();
  return drain(db, "job_outbox", sql`status = 'done' AND done_at < ${cutoff}::timestamptz`);
}

/** An unread one stays, however old. */
export function pruneReadNotices(db: Db, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - READ_NOTICES_KEPT_DAYS * DAY_MS).toISOString();
  return drain(db, "inbox_notices", sql`read_at IS NOT NULL AND read_at < ${cutoff}::timestamptz`);
}

export async function housekeep(db: Db, now: Date = new Date()): Promise<Record<string, number>> {
  const parts: Housekeeping[] = [
    { name: "done jobs", run: pruneDoneJobs },
    { name: "read notices", run: pruneReadNotices },
    { name: "destination posts", run: pruneDestinationPosts },
    ...Object.values(AREA_HOUSEKEEPING).flat(),
  ];
  const counts: Record<string, number> = {};
  for (const part of parts) {
    try {
      counts[part.name] = await part.run(db, now);
    } catch (err) {
      console.error(`housekeeping: ${part.name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`housekeeping: ${Object.entries(counts).map(([name, n]) => `${name} ${n}`).join(", ")}`);
  return counts;
}

export async function runHousekeeping(db: Db, jobId: string, now: Date = new Date()): Promise<Record<string, number>> {
  await enqueueNextRun(db, "housekeeping.daily", jobId, new Date(now.getTime() + DAY_MS));
  return housekeep(db, now);
}
