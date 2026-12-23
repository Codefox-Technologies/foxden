import type { JobRow } from "@codefox/shared/jobs/outbox.ts";
import { createJobWorker } from "@codefox/shared/jobs/worker.ts";
import { getDb } from "@/lib/db/client";
import { dispatchJob } from "@/lib/jobs/handlers";
import { registerAllHandlers } from "@/lib/jobs/register";
import { JOB_QUEUES, jobOutboxQueue, leaseJobs, type JobQueue } from "@/lib/jobs/service";

/**
 * Until none is left, jobs a handler enqueues included. A handler that throws fails the drain. Returns the
 * kinds run, in order.
 */
export async function drainJobs(opts: { queues?: JobQueue[] } = {}): Promise<string[]> {
  registerAllHandlers();
  const ran: string[] = [];
  const errors: unknown[] = [];
  const worker = createJobWorker({
    outbox: jobOutboxQueue,
    dispatch: async (job: JobRow) => {
      ran.push(job.kind);
      try { await dispatchJob(job); } catch (e) { errors.push(e); throw e; }
    },
  });
  for (let round = 0; round < 1000; round++) {
    const jobs = await leaseJobs(getDb(), "test-drain", 50, 60, undefined, { queues: opts.queues ?? JOB_QUEUES });
    if (!jobs.length) {
      if (errors.length) throw errors[0];
      return ran;
    }
    await worker.processBatch(getDb(), jobs);
  }
  throw new Error("drainJobs: jobs keep coming");
}
