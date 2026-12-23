/**
 * A lane runs one job at a time, so the process runs two (`LANES`): the brain's, whose runs wait on a
 * model, and everything else.
 */
import { createJobWorker, type JobWorker } from "@codefox/shared/jobs/worker.ts";
import type { Db } from "@/lib/db/client";
import { HANDLERS, LANES } from "./handlers";
import { deliveryOutbox, destinationOf, DESTINATIONS, type DeliveryHandlers, type DeliveryJob, type PeriodicTask } from "./jobs";

export interface DeliveryLaneOptions {
  handlers?: readonly DeliveryHandlers[];
  pollMs?: number;
  batch?: number;
}

export interface DeliveryLane extends JobWorker<Db> {
  /** One pass, which the loop repeats: the periodic tasks that are due, then one batch of due deliveries. Answers how many it leased. */
  tick(workerId: string): Promise<number>;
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

export const createDeliveryLanes = (db: Db): DeliveryLane[] => LANES.map((handlers) => createDeliveryLane(db, { handlers }));

/** A process's worker with the lanes beside it: every loop runs, and all stop and drain together (lib/files/worker.ts). */
export function withDeliveryLanes(lanes: readonly DeliveryLane[], worker: JobWorker<Db>): JobWorker<Db> {
  return {
    processBatch: worker.processBatch,
    loop: async (db, workerId) => {
      await Promise.all([worker.loop(db, workerId), ...lanes.map((lane, i) => lane.loop(db, `${workerId}:deliver${i ? `-${i + 1}` : ""}`))]);
    },
    stop: () => {
      worker.stop();
      for (const lane of lanes) lane.stop();
    },
  };
}
