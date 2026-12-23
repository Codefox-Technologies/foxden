import { createJobOutbox, type EnqueueOptions } from "@codefox/shared/jobs/outbox.ts";
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema/job-outbox";
import { newId } from "@/lib/ids";

/**
 * What is Sechura's is the kind and queue vocabulary and the wake-up channel; the rest is the suite's
 * shared outbox.
 */
export type JobKind =
  | "jobs.purge"                   // recurring: outbox + export retention
  | "notify.deliver"               // Fanned out after the command commits
  | "conversion.expand_history"    // Staged conversion history → record_event
  | "import.run"                   // Import batches
  | "export.run"                   // A view export → a stored file behind a signed link
  | "people.sync"
  | "suite.subscribe"              // ask Foxden Admin for the suite events automations start from (lib/suite-events/subscribe.ts)
  | "suite.flush"                  // recurring: post what the suite is told to Foxden Admin (lib/suite-events/producer.ts)
  | "suite.late"                   // recurring: items that passed their due day, told once (lib/suite-events/late.ts)
  | "work.tell"                    // tell the app a record came from that it is finished, or no longer is (lib/suite/work-door.ts)
  | "digest.run"                   // recurring: email digests, hourly (lib/jobs/digests.ts)
  | "compute.recalc"               // Recalculate a record's dirty computed fields (queue `compute`)
  | "ai.column"                    // One AI column of one record, handed off by the compute pass (queue `ai`)
  | "ai.purge"                     // recurring: the AI call ledger past 400 days (lib/ai/ledger.ts)
  // The automation run engine (lib/automations/engine)
  | "automation.dispatch"          // decide one automation_dispatch row: filters, conditions, start the run
  | "automation.node"              // run one node of a run (checkpoint + next node in one transaction)
  | "automation.match"             // pair open wait_for waits with committed events on one correlation
  | "automation.wait_due"          // a `wait` timer fired
  | "automation.wait_timeout"      // a `wait_for` timed out
  | "automation.sweep"             // recurring: reconciliation backstop + retention
  | "sla.timer"                    // An SLA warning/breach timer at its computed instant
  | "sla.tell"                     // an SLA warning or breach no automation told anybody of: its people hear
  | "calendar.tick"                // Recurring, the recurrence generator + date.reached / record.idle / schedule sweeps
  | "document.render"              // Render a document template for a person (lib/documents/render.ts)
  | "approval.timer"              // An approval's reminder, escalation or timeout
  | "approval.external"            // Email an external approver (client or address) their magic links
  // Inbound + outbound (lib/inbound, lib/automations/adapters/{webhook,email})
  | "email.resend"                 // one-click resend of an uncertain email effect (at most once)
  | "inbound.purge"                // recurring: inbound events past 30 days, Mailgun tokens past their window
  | "public.purge"                 // recurring: public link access log past 90 days
  | "security.purge"               // recurring: security_event past 400 days
  | "bulk.run"                     // One batch of a large batch action (lib/ui/bulk.ts)
  | "portal.rebuild"               // Write a board's next portal generation and publish it
  | "portal.notify"                // Email a client of a followed status change or a reply, read as them through the portal
  | "ai.email_send"                // Send an AI-drafted email a person released (at most once; lib/ai/step/drafts.ts)
  // Reminders and browser push (lib/core/reminders, lib/push)
  | "reminder.fire"                // one reminder's inbox entry, at its time (a moved reminder books a new one)
  | "push.send"                    // one person's push about one record, coalesced to one per 5 minutes
  | "signature.sync"              // recurring: where documents sent for signature stand in Corsac (lib/signatures)
  | "scim.purge"                   // SCIM audit retention, recurring (lib/scim/audit.ts)
  | (typeof RETIRED_JOBS)[number];

/** register.ts drains them. */
export const RETIRED_JOBS = ["automation.shadow", "automation.shadow_sweep", "agent.webhook", "agent.purge"] as const;

/**
 * `compute`, `documents` and `ai` each have their own worker loops, so a slow import, a render of up to 30
 * s or a slow model never delays the others. Every model call made off the request path goes on `ai`.
 */
export type JobQueue = "default" | "compute" | "documents" | "ai";
export const JOB_QUEUES: JobQueue[] = ["default", "compute", "documents", "ai"];

/** Payload: the job's queue. */
export const JOB_WAKE_CHANNEL = "sechura_jobs";

export type { JobRow } from "@codefox/shared/jobs/outbox.ts";
export type DbOrTx = Db | Tx;

/** What each watched job says when it has failed for good. */
const WATCHED: Partial<Record<string, { table: string; key: string; failure: string }>> = {
  "import.run": { table: "import_job", key: "importId", failure: "The import stopped because of a problem on our side. The records it had made are on the board: import only the rows that are missing." },
  "export.run": { table: "export_job", key: "exportId", failure: "The export didn't work because of a problem on our side. Try again, or export fewer records." },
  "bulk.run": { table: "bulk_job", key: "bulkId", failure: "The change stopped because of a problem on our side. Some records may not have been changed." },
};

/** What the person is watching says it failed, instead of running for ever. */
export async function gaveUp(conn: DbOrTx, job: { id: string; kind: string }): Promise<void> {
  const w = WATCHED[job.kind];
  if (!w) return;
  await conn.execute(sql`
    UPDATE ${sql.identifier(w.table)} SET status = 'failed', failure = ${w.failure}, finished_at = now()
    WHERE status IN ('pending', 'running') AND id::text = (SELECT payload->>${w.key} FROM job_outbox WHERE id = ${job.id})`);
}

const outbox = createJobOutbox<DbOrTx, JobKind, typeof jobOutbox>({
  table: jobOutbox,
  newJobId: newId,
  notify: { channel: JOB_WAKE_CHANNEL },
  onReapedToDead: (job, db) => gaveUp(db, job),
});

/**
 * In the caller's transaction, so the job exists iff the write that caused it committed. `null` = the
 * idempotency key is already enqueued.
 */
export function enqueueJob(
  tx: DbOrTx,
  kind: JobKind,
  payload: Record<string, unknown>,
  opts: Omit<EnqueueOptions, "queue"> & { queue?: JobQueue } = {},
): Promise<string | null> {
  return outbox.enqueueJob(tx, kind, payload, { ...opts, queue: opts.queue ?? "default" });
}

export const { leaseJobs } = outbox;

export const jobOutboxQueue = outbox;
