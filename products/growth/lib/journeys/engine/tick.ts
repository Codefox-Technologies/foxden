import { sql } from "drizzle-orm";
import { fennecTasksWaiting } from "../fennec-tasks";
import type { Db, DbOrTx } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";

/**
 * A scan is keyed by the minute: one that died leaves its due time where it was, and a key by that time would never
 * run again. A check is keyed by its due time, which the check moves first.
 */
export const JOURNEYS_TICK_MS = 60_000;

export async function enqueueJourneysTickOnBoot(dbx: DbOrTx): Promise<void> {
  await enqueueChainOnBoot(dbx, "journeys.tick", "journeys.tick:boot");
}

export async function runJourneysTick(db: Db, jobId: string, now: Date = new Date()): Promise<{ scans: number; checks: number; advance: boolean }> {
  await enqueueNextRun(db, "journeys.tick", jobId, new Date(now.getTime() + JOURNEYS_TICK_MS));
  const scans = (await db.execute(sql`
    SELECT j.id FROM journeys j
    WHERE j.state = 'live' AND j.next_scan_at <= ${now.toISOString()}
      AND NOT EXISTS (SELECT 1 FROM job_outbox o WHERE o.kind = 'journey.scan' AND o.status IN ('pending', 'running') AND o.payload ->> 'journeyId' = j.id)
    ORDER BY j.next_scan_at LIMIT 500`)) as unknown as Array<{ id: string }>;
  const minute = now.toISOString().slice(0, 16);
  for (const j of scans) await enqueueJob(db, "journey.scan", { journeyId: j.id }, { idempotencyKey: `journey.scan:${j.id}:tick:${minute}` });
  const checks = (await db.execute(sql`
    SELECT id, next_check_at FROM journeys WHERE state IN ('live', 'paused') AND next_check_at <= ${now.toISOString()} ORDER BY next_check_at LIMIT 500`)) as unknown as Array<{ id: string; next_check_at: string }>;
  for (const j of checks) await enqueueJob(db, "journey.check", { journeyId: j.id }, { idempotencyKey: `journey.check:${j.id}:${new Date(j.next_check_at).toISOString()}` });
  const [due] = (await db.execute(sql`
    SELECT EXISTS (SELECT 1 FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id AND j.state = 'live'
      WHERE e.state = 'active' AND e.next_run_at <= ${now.toISOString()}) AS due,
      EXISTS (SELECT 1 FROM job_outbox WHERE kind = 'journeys.advance' AND status IN ('pending', 'running')) AS running`)) as unknown as Array<{ due: boolean; running: boolean }>;
  const advance = Boolean(due?.due && !due.running);
  if (advance) await enqueueJob(db, "journeys.advance", {}, { idempotencyKey: `journeys.advance:${now.toISOString().slice(0, 16)}` });
  await settleWebhookRuns(db, now);
  if (await fennecTasksWaiting(db)) await enqueueJob(db, "journeys.fennec_tasks", {}, { idempotencyKey: `journeys.fennec_tasks:${now.toISOString().slice(0, 16)}` });
  return { scans: scans.length, checks: checks.length, advance };
}

/** Dropped means its destination was failing for a day: the run is failed. */
export async function settleWebhookRuns(db: DbOrTx, now: Date = new Date()): Promise<number> {
  const settled = (await db.execute(sql`
    UPDATE journey_step_runs r SET
      outcome = CASE WHEN p.state = 'posted' THEN 'done' ELSE 'failed' END,
      detail = CASE WHEN p.state = 'posted' THEN NULL WHEN p.state = 'dropped' THEN 'dropped' ELSE 'post_failed' END,
      finished_at = coalesce(p.finished_at, ${now.toISOString()}::timestamptz)
    FROM destination_posts p
    WHERE p.source = 'journey' AND p.state IN ('posted', 'failed', 'dropped') AND p.created_at > ${now.toISOString()}::timestamptz - interval '3 days'
      AND r.enrolment_id = p.enrolment_id AND r.step_id = p.step_id AND r.outcome = 'queued'
    RETURNING r.id`)) as unknown as unknown[];
  return settled.length;
}
