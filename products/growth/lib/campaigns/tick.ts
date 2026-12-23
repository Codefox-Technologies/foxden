import { sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { giveBackToDailyAllowance } from "@/lib/mail/allowance";
import { refreshCounts } from "./counts";
import { IN_DOUBT } from "./send";
import { startKey } from "./release";

/**
 * The safety net under every chain of campaign jobs: a due campaign's start is queued under the same key its schedule
 * used, so it starts once; a sending campaign with no live job gets going again; a cancelled campaign's rows a worker
 * died holding are recorded as what they are (in doubt when handed over, else cancelled).
 */
export const CAMPAIGN_TICK_MS = 60 * 1000;

export async function enqueueCampaignTickOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "campaigns.tick", "campaigns.tick:boot");
}

export async function runCampaignTick(db: Db, jobId: string, now: Date = new Date()): Promise<{ started: number; rearmed: number }> {
  await enqueueNextRun(db, "campaigns.tick", jobId, new Date(now.getTime() + CAMPAIGN_TICK_MS));
  const due = (await db.execute(sql`
    SELECT id, scheduled_at FROM campaigns WHERE state = 'scheduled' AND scheduled_at <= ${now.toISOString()} LIMIT 100`)) as unknown as Array<{ id: string; scheduled_at: string }>;
  for (const c of due) await enqueueJob(db, "campaign.start", { campaignId: c.id }, { idempotencyKey: startKey(c.id, new Date(c.scheduled_at)) });

  const stalled = (await db.execute(sql`
    SELECT c.id, c.fanout_done, c.send_chain FROM campaigns c
    WHERE c.state = 'sending'
      -- A test of two subjects waiting for a person, or for its time (its batch is queued for then), has nothing to do.
      -- (A campaign with no test has no phase: a null here is false, never a NOT NULL that leaves every such send out.)
      AND NOT coalesce(c.test_phase = 'waiting' AND (c.frozen -> 'subjectTest' ->> 'pick' = 'manual' OR c.test_decide_at > ${now.toISOString()}), false)
      -- A journey's email with nothing waiting is idle, not stalled: it is woken when someone reaches it.
      AND (c.journey_id IS NULL OR EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = c.id AND r.state IN ('queued', 'sending')))
      AND NOT EXISTS (
      SELECT 1 FROM job_outbox j
      WHERE j.kind IN ('campaign.start', 'campaign.send_batch') AND j.status IN ('pending', 'failed', 'running') AND j.payload->>'campaignId' = c.id)
    LIMIT 100`)) as unknown as Array<{ id: string; fanout_done: boolean; send_chain: number }>;
  for (const c of stalled) {
    if (!c.fanout_done) await enqueueJob(db, "campaign.start", { campaignId: c.id }, { idempotencyKey: `campaign.start:${c.id}:rearm:${jobId}` });
    else await enqueueJob(db, "campaign.send_batch", { campaignId: c.id, chain: c.send_chain }, { idempotencyKey: `campaign.send:${c.id}:${c.send_chain}:rearm:${jobId}` });
  }

  const settled = (await db.execute(sql`
    UPDATE campaign_recipients r SET state = 'failed', failure = ${IN_DOUBT}, next_attempt_at = NULL, updated_at = ${now.toISOString()}
    FROM campaigns c
    WHERE c.id = r.campaign_id AND c.state = 'cancelled' AND r.state = 'sending' AND r.first_attempt_at IS NOT NULL AND r.next_attempt_at < ${now.toISOString()}
    RETURNING r.campaign_id`)) as unknown as Array<{ campaign_id: string }>;
  // Claimed by a worker that died before its hand-over: nothing went, so it is closed as the cancel closed the rest, and
  // what it took from the day's limit is given back.
  const unsent = await db.transaction(async (tx) => {
    const rows = (await tx.execute(sql`
      WITH was AS (
        SELECT r.campaign_id, r.contact_id, r.allowance_taken, r.allowance_domain_id FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
        WHERE c.state = 'cancelled' AND r.state = 'sending' AND r.first_attempt_at IS NULL AND r.next_attempt_at < ${now.toISOString()}
        FOR UPDATE OF r
      )
      UPDATE campaign_recipients r SET state = 'skipped', skip_reason = 'cancelled', allowance_taken = false, allowance_domain_id = NULL, first_provider = NULL,
        next_attempt_at = NULL, updated_at = ${now.toISOString()}
      FROM was WHERE r.campaign_id = was.campaign_id AND r.contact_id = was.contact_id
      RETURNING r.campaign_id, was.allowance_taken AS took, was.allowance_domain_id AS domain_id`)) as unknown as Array<{ campaign_id: string; took: boolean; domain_id: string | null }>;
    // In the order of the domains' ids, the take's lock order, and all to the workspace's day.
    const byDomain = new Map<string | null, number>();
    for (const r of rows) if (r.took) byDomain.set(r.domain_id, (byDomain.get(r.domain_id) ?? 0) + 1);
    for (const [domainId, n] of [...byDomain].sort(([a], [b]) => (a ?? "").localeCompare(b ?? ""))) await giveBackToDailyAllowance(tx, n, now, domainId);
    return rows;
  });
  // Nobody waits in a cancelled campaign: a row a worker gave back after the cancel (a rate limit, an answer that it was
  // not sent) is closed as the cancel closed the rest.
  const closed = (await db.execute(sql`
    UPDATE campaign_recipients r SET state = 'skipped', skip_reason = 'cancelled', next_attempt_at = NULL, updated_at = ${now.toISOString()}
    FROM campaigns c
    WHERE c.id = r.campaign_id AND c.state = 'cancelled' AND r.state = 'queued'
    RETURNING r.campaign_id`)) as unknown as Array<{ campaign_id: string }>;
  for (const id of new Set([...settled, ...unsent, ...closed].map((r) => r.campaign_id))) await refreshCounts(db, id);
  return { started: due.length, rearmed: stalled.length };
}
