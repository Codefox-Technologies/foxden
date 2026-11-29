/**
 * The delivery lane, the design's outbox worker (§15.1). It leases the `library.deliver.*` jobs its handler
 * modules declare (./handlers), and the write path's events consumed as the notice lane's inputs
 * (`CONSUMED_EVENTS`, ./jobs.ts), runs each with its handler, and runs their periodic tasks on their
 * intervals. §15.1 puts this worker in `app`; phase 1 put job leasing in the extractor's process, so the
 * lane runs there (lib/files/worker.ts), beside extraction and mirrors, and the app only enqueues.
 *
 * A delivery that throws is tried again by the suite's queue, 2^n minutes after its nth try, and given up
 * on (`dead`) after its last: `LIBRARY_DELIVERY_ATTEMPTS`, set on the job when it is enqueued (./jobs.ts).
 * A dead delivery is an alert (`outbox-failed`) until someone retries it, and backlog and failures are
 * measured per destination (lib/ops/metrics.ts). With no kind and no task declared, the lane leases
 * nothing and does not poll.
 *
 * SIGTERM drains it with the extractor: nothing new is leased, and the deliveries running finish.
 */
import { createJobWorker, type JobWorker } from "@codefox/shared/jobs/worker.ts";
import type { Db } from "@/lib/db/client";
import { HANDLERS } from "./handlers";
import { deliveryOutbox, destinationOf, DESTINATIONS, type DeliveryHandlers, type DeliveryJob, type PeriodicTask } from "./jobs";

export interface DeliveryLaneOptions {
  /** The modules it runs; ./handlers' by default. */
  handlers?: readonly DeliveryHandlers[];
  /** How long it waits after a pass that leased nothing. */
  pollMs?: number;
  /** Deliveries leased at once. */
  batch?: number;
}

export interface DeliveryLane extends JobWorker<Db> {
  /** One pass, which the loop repeats: the periodic tasks that are due, then one batch of due deliveries. Answers how many it leased. */
  tick(workerId: string): Promise<number>;
  /** The kinds it leases. */
  readonly kinds: readonly string[];
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createDeliveryLane(db: Db, opts: DeliveryLaneOptions = {}): DeliveryLane {
  const handlers = new Map<string, DeliveryJob>();
  const tasks: PeriodicTask[] = [];
  for (const module of opts.handlers ?? HANDLERS) {
    for (const [kind, run] of Object.entries(module.jobs)) {
      if (!run) continue;
      if (!destinationOf(kind)) throw new Error(`[deliver] ${kind} is not library.deliver.<${DESTINATIONS.join("|")}>.<what>, nor a write event the lane consumes`);
      if (handlers.has(kind)) throw new Error(`[deliver] ${kind} is declared by two handler modules`);
      handlers.set(kind, run);
    }
    tasks.push(...module.periodic);
  }
  const kinds = [...handlers.keys()];
  const base = createJobWorker<Db>({
    outbox: deliveryOutbox,
    dispatch: async (job) => {
      const run = handlers.get(job.kind);
      if (!run) throw new Error(`no handler for ${job.kind}`);
      await run(job.payload, { db, job, lastAttempt: job.attempts >= job.maxAttempts });
    },
  });
  const lastRun = new Map<PeriodicTask, number>();
  const pollMs = opts.pollMs ?? 5_000;
  let running = true;

  async function tick(workerId: string): Promise<number> {
    for (const task of tasks) {
      const last = lastRun.get(task);
      if (last !== undefined && Date.now() - last < task.everyMs) continue;
      lastRun.set(task, Date.now());
      try {
        await task.run(db);
      } catch (err) {
        console.error(`[deliver] ${task.name}:`, err);
      }
    }
    if (!kinds.length) return 0;
    await deliveryOutbox.reapStuckJobs(db);
    const leased = await deliveryOutbox.leaseJobs(db, workerId, opts.batch ?? 10, undefined, kinds);
    if (leased.length) await base.processBatch(db, leased);
    return leased.length;
  }

  async function loop(_db: Db, workerId: string): Promise<void> {
    if (!kinds.length && !tasks.length) return;
    console.log(`[deliver] ${workerId} started: ${kinds.length} kind(s), ${tasks.length} periodic task(s)`);
    while (running) {
      let leased = 0;
      try {
        leased = await tick(workerId);
      } catch (err) {
        console.error("[deliver] loop error:", err);
      }
      // A full batch goes again at once; otherwise wait for more.
      if (leased < (opts.batch ?? 10) && running) await sleep(pollMs);
    }
  }

  return { processBatch: base.processBatch, loop, stop: () => void (running = false), tick, kinds };
}

/** A process's worker with the lane beside it: both loops run, and both stop and drain together (lib/files/worker.ts). */
export function withDeliveryLane(lane: DeliveryLane, worker: JobWorker<Db>): JobWorker<Db> {
  return {
    processBatch: worker.processBatch,
    loop: async (db, workerId) => {
      await Promise.all([worker.loop(db, workerId), lane.loop(db, `${workerId}:deliver`)]);
    },
    stop: () => {
      worker.stop();
      lane.stop();
    },
  };
}
