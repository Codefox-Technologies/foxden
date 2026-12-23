import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import { createJobOutbox, type EnqueueOptions, type JobRow } from "@codefox/shared/jobs/outbox.ts";
import type { RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { jobOutbox } from "@/db/schema";

/**
 * Jobs are enqueued in the same transaction as the domain write that triggers them, so a crash can never
 * lose or double-run an automation. `retryJob` bumps the lease generation, so a stale holder of the old
 * run can never settle the new one.
 */

type JobKind =
  | "email.send"
  // Not queued any more. An older build's row still in the outbox ends whoever is left in a sequence (modules/sequences/ended.ts).
  | "sequence.tick"
  // After the hand-over to Growth, an automation's enrol or stop delivered to Growth's door (integrations/growth/sequences.ts).
  | "growth.sequence_enrol"
  | "growth.sequence_stop"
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
  // Once a day: the dates rules remind of (deals/date-rules.ts).
  | "deal_dates.daily"
  | "pulse.opportunity_qualified"
  // Not to be renamed to the retired `pulse.opportunity_signed` kind: deploy/verify-pulse-cutover.sh fails a
  // deploy while any such job is unfinished.
  | "pulse.opportunity_won"
  // A handed-off opportunity deleted here, as `opportunity.deleted`.
  | "pulse.opportunity_deleted"
  | "stage_proposal.push"
  | "acquisition.cleanup"
  | "engagement.recompute"
  | "lead.referral_alert"
  // A bell notice mailed to a person who chose email at once for its topic (notifications/email.ts).
  | "notice.email"
  | "lead.rebook_sweep"
  // Daily: park unanswered leads and return the ones whose come-back is due (leads/nurture.ts).
  | "lead.nurture_sweep"
  // Daily: bell rows past their ninety days (notifications/inbox.ts).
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
  // Arctic said one person's calendar changed (integrations/arctic/calendars.ts).
  | "calendar.from_arctic"
  | "paper.prepare"
  | "paper.sync"
  // Daily: a paper template Corsac no longer gives this instance's key, told to the admins once (paper/send.ts).
  | "paper.template_check"
  | "corsac.view_push"
  | "corsac.view_brief"
  | "corsac.view_email"
  // A company told to Library, and one document moved into its client space.
  | "library.company_event"
  | "library.document_move"
  // A copy of a new version filed in Library while documents live here.
  | "library.file";

export type { EnqueueOptions };

export type LeasedJob = JobRow;

/** 1m, 4m, 9m, 16m, 25m, at most an hour; dead after five attempts unless enqueued with more. */
export const FENNEC_RETRY: RetryPolicy = { baseMs: 60_000, growth: "quadratic", capMs: 60 * 60_000, maxAttempts: 5 };
/** A lease is renewed every three minutes while its job runs, so it only lapses when the worker has died. */
export const FENNEC_LEASE_SECONDS = 10 * 60;

export const fennecOutbox = createJobOutbox<DbOrTx, JobKind, typeof jobOutbox>({
  table: jobOutbox,
  newJobId: () => newId("job"),
  retryPolicy: FENNEC_RETRY,
  leaseSeconds: FENNEC_LEASE_SECONDS,
  statusEnum: "job_status",
  // Without this a job that hangs rather than throws is re-leased on every poll for ever.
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

/**
 * Payload, job id and idempotency key stay unchanged, so a Pulse event is redelivered as the same
 * immutable event. The status filter is what makes a requeue safe, not the kind.
 */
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
