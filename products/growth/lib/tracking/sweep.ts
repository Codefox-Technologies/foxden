import { sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { getTracking } from "./setting";

/**
 * The daily sweep: every open and click older than `email_events_keep_months` is removed, a thousand rows a statement
 * so no transaction holds the whole table (null: nothing is swept). A recipient's times, and which links they
 * clicked, go once all of their events are past the period; the counts stay, so every campaign total stays as it was.
 */
export const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
const PAGE = 1000;

export async function enqueueTrackingSweepOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "tracking.sweep_daily", `tracking.sweep_daily:boot:${new Date().toISOString().slice(0, 10)}`);
}

export async function sweepEvents(db: Db, now: Date = new Date()): Promise<number> {
  const { keepMonths } = await getTracking(db);
  if (keepMonths === null) return 0;
  const cutoff = sql`${now.toISOString()}::timestamptz - make_interval(months => ${keepMonths}::int)`;
  let removed = 0;
  for (;;) {
    const gone = (await db.execute(sql`
      DELETE FROM email_events WHERE id IN (
        SELECT id FROM email_events WHERE at < ${cutoff} LIMIT ${PAGE})
      RETURNING id`)) as unknown as unknown[];
    removed += gone.length;
    if (gone.length < PAGE) break;
  }
  const page = async (set: ReturnType<typeof sql>, past: ReturnType<typeof sql>) => {
    for (;;) {
      const done = (await db.execute(sql`
        UPDATE campaign_recipients r SET ${set}
        FROM (SELECT campaign_id, contact_id FROM campaign_recipients WHERE ${past} LIMIT ${PAGE}) p
        WHERE r.campaign_id = p.campaign_id AND r.contact_id = p.contact_id
        RETURNING r.contact_id`)) as unknown as unknown[];
      if (done.length < PAGE) return;
    }
  };
  await page(sql`first_clicked_at = NULL, last_clicked_at = NULL, clicked_links = '{}'`, sql`last_clicked_at < ${cutoff}`);
  await page(sql`first_opened_at = NULL, last_opened_at = NULL`, sql`last_opened_at < ${cutoff}`);
  return removed;
}

export async function runTrackingSweep(db: Db, jobId: string, now: Date = new Date()): Promise<number> {
  await enqueueNextRun(db, "tracking.sweep_daily", jobId, new Date(now.getTime() + SWEEP_EVERY_MS));
  return sweepEvents(db, now);
}
