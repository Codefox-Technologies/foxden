import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import { createJobOutbox, type EnqueueOptions, type JobRow } from "@codefox/shared/jobs/outbox.ts";
import type { RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { jobOutbox } from "@/db/schema";

/**
 * Durable DB-backed job outbox. Jobs are enqueued in the SAME
 * transaction as the domain write that triggers them, so a crash can
 * never lose or double-run an automation. The worker leases with
 * FOR UPDATE SKIP LOCKED.
 *
 * The queries are the suite's shared outbox (`@codefox/shared/jobs/outbox.ts`),
 * what was Fennec's own before then is its options below:
 * a ten-minute lease (a transcription runs for minutes), n² minute backoff
 * capped at an hour, the `job_status` enum, and a reaper that backs off rather
 * than re-queueing at once. `retryJob` stays here: the MCP tool and the Job
 * queue page need the row back for the audit entry, and it bumps the lease
 * generation so a stale holder of the old run can never settle the new one.
 */

type JobKind =
  | "email.send"
  | "sequence.tick"
  | "automation.evaluate"
  | "webhook.process"
  | "call.fetch_transcript"
  | "call.transcribe"
  | "call.transcribe_backfill"
  // Hourly: calls stored with nobody, linked to whoever owns the number now (calls/relink.ts).
  | "call.relink_unmatched"
  // Hourly: calls in CloudTalk's history the webhook never delivered (calls/cloudtalk-reconcile.ts).
  | "call.reconcile_cloudtalk"
  | "call.extract_signals"
  | "call.missed_push"
  // An hour after a connected call, its Contacted move is final (leads/outreach.ts).
  | "call.settle_outreach"
  | "push.send"
  | "sla.scan"
  | "task.reminders"
  | "task.digest"
  | "deal_health.nightly"
  | "deal.predict"
  | "forecast.snapshot"
  | "insights.team_narrative"
  | "pulse.opportunity_qualified"
  // Play 18: the win, as `opportunity.signed`. Not the retired
  // `pulse.opportunity_signed` kind, which deploy/verify-pulse-cutover.sh
  // still fails a deploy on while any such job is unfinished.
  | "pulse.opportunity_won"
  // A handed-off opportunity deleted here, as `opportunity.deleted` (deals/service.ts `deleteDeal`).
  | "pulse.opportunity_deleted"
  | "stage_proposal.push"
  | "acquisition.score"
  | "acquisition.release_queued"
  | "acquisition.health_scan"
  | "acquisition.cleanup"
  | "acquisition.collect_first_party"
  | "engagement.recompute"
  | "lead.referral_alert"
  // A bell notice mailed to a person who chose email at once for its topic (notifications/email.ts).
  | "notice.email"
  | "lead.rebook_sweep"
  // Daily: bell rows past their ninety days (notifications/feed.ts).
  | "notifications.sweep"
  // Every five minutes while Codefox Admin manages people: its granted roles onto users (access/people-from-admin.ts).
  | "people.sync_from_admin"
  | "lusha.enrich_contact"
  | "company.brand_kit"
  | "company.contact_photos"
  | "google.auto_sync"
  | "google.backfill_contact"
  // Outlook mail and calendar (Microsoft 365): the same two, over Graph.
  | "microsoft.auto_sync"
  | "microsoft.backfill_contact"
  | "paper.prepare"
  | "paper.sync"
  // Daily: a paper template Corsac no longer gives this instance's key, told to the admins once (paper/send.ts).
  | "paper.template_check"
  | "corsac.view_push"
  | "corsac.view_brief"
  | "corsac.view_email"
  // Client documents in Library (phase 2): a company told to Library, and one document moved into its client space.
  | "library.company_event"
  | "library.document_move"
  // The suite's one document home: a copy of a new version filed in Library while documents live here.
  | "library.file";

export type { EnqueueOptions };

/** A leased job, as the shared outbox returns it (`lockedBy` is the worker's id). */
export type LeasedJob = JobRow;

/** 1m, 4m, 9m, 16m, 25m ... at most an hour; dead after five attempts unless enqueued with more. */
const FENNEC_RETRY: RetryPolicy = { baseMs: 60_000, growth: "quadratic", capMs: 60 * 60_000, maxAttempts: 5 };
/** A lease is renewed every three minutes while its job runs, so it only lapses when the worker has died. */
export const FENNEC_LEASE_SECONDS = 10 * 60;

export const fennecOutbox = createJobOutbox<DbOrTx, JobKind, typeof jobOutbox>({
  table: jobOutbox,
  newJobId: () => newId("job"),
  retryPolicy: FENNEC_RETRY,
  leaseSeconds: FENNEC_LEASE_SECONDS,
  statusEnum: "job_status",
  // A job that HANGS rather than throws used to be re-leased on the next poll
  // forever: the reaper now backs it off and dead-letters it by the same rule
  // as a throw.
  reapWithBackoff: true,
});

/** Null → duplicate idempotency key, already enqueued. */
export function enqueueJob(
  tx: DbOrTx,
  kind: JobKind,
  payload: Record<string, unknown>,
  opts: EnqueueOptions = {},
): Promise<string | null> {
  return fennecOutbox.enqueueJob(tx, kind, payload, opts);
}

/** Requeue a failed or dead outbox job after operator review. Payload, job id,
 * and idempotency key remain unchanged, so a Pulse event is redelivered as the
 * same immutable event.
 *
 * It used to also require kind = 'pulse.opportunity_qualified'. The Job queue
 * page lists dead jobs of every kind, so an admin looking at a dead
 * call.transcribe got a page that named the problem and no button to act on it.
 * The status filter is what makes a requeue safe here, not the kind. */
export async function retryJob(db: DbOrTx, jobId: string) {
  const [job] = await db
    .update(jobOutbox)
    .set({
      status: "pending",
      attempts: 0,
      runAt: new Date(),
      lastError: null,
      lockedAt: null,
      lockedBy: null,
      leaseExpiresAt: null,
      doneAt: null,
      leaseGeneration: dsql`${jobOutbox.leaseGeneration} + 1`,
    })
    .where(
      and(
        eq(jobOutbox.id, jobId),
        inArray(jobOutbox.status, ["failed", "dead"]),
      ),
    )
    .returning({
      id: jobOutbox.id,
      kind: jobOutbox.kind,
      payload: jobOutbox.payload,
    });
  if (!job) throw new Error("Only failed or dead jobs can be retried");
  return job;
}

/** Lease up to `limit` due jobs using SKIP LOCKED; marks them running. */
export function leaseJobs(db: DbOrTx, workerId: string, limit = 10): Promise<LeasedJob[]> {
  return fennecOutbox.leaseJobs(db, workerId, limit);
}

export function completeJob(db: DbOrTx, job: LeasedJob): Promise<boolean> {
  return fennecOutbox.completeJob(db, job);
}

export function renewJobLease(db: DbOrTx, job: LeasedJob, now = new Date()): Promise<boolean> {
  return fennecOutbox.renewJobLease(db, job, now);
}

/** Backoff by `FENNEC_RETRY`. Dead after maxAttempts. False = the lease was lost. */
export function failJob(db: DbOrTx, job: LeasedJob, error: unknown): Promise<boolean> {
  return fennecOutbox.failJob(db, job, error instanceof Error ? error.message : String(error));
}

/** Recover jobs stuck in `running` after a worker crash: backed off, or dead once out of attempts. */
export function reapStuckJobs(db: DbOrTx): Promise<number> {
  return fennecOutbox.reapStuckJobs(db);
}
