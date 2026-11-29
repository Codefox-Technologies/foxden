/**
 * The job worker: a kind → handler registry, the batch processor with its
 * lease heartbeat, the poll loop and the process entrypoint shell. Storage is
 * `./outbox.ts`; the product supplies its handlers and its boot-time sweeps.
 *
 * Multiple workers are safe. The batch logic is `processBatch` so tests can
 * drive it directly (with short leases and an injected dispatch) instead of
 * spawning real worker processes.
 */

import { hostname } from "node:os";
import { pathToFileURL } from "node:url";

import type { JobOutbox, JobRow } from "./outbox.ts";
import { retryAfterOf } from "./retry.ts";

const POLL_INTERVAL_MS = 5_000;
const BATCH_SIZE = 10;
const HEARTBEAT_MS = 30_000;

export type JobHandler = (payload: Record<string, unknown>, job: JobRow) => Promise<void>;

/**
 * Job-kind → handler registry. Handlers are registered by the modules that own
 * them and run in the worker, outside any DB transaction.
 */
export function createJobRegistry<TKind extends string>(): {
  registerHandler(kind: TKind, fn: JobHandler): void;
  dispatchJob(job: JobRow): Promise<void>;
} {
  const registry = new Map<string, JobHandler>();

  function registerHandler(kind: TKind, fn: JobHandler): void {
    registry.set(kind, fn);
  }

  async function dispatchJob(job: JobRow): Promise<void> {
    const fn = registry.get(job.kind);
    if (!fn) throw new Error(`no handler for job kind ${job.kind}`);
    await fn(job.payload, job);
  }

  return { registerHandler, dispatchJob };
}

export interface ProcessBatchOptions {
  /** Lease-renewal tick; must be well under leaseSeconds. Default the worker's, else 30s. */
  heartbeatMs?: number;
  /** Lease duration granted on each renewal. Default the worker's, else the outbox's. */
  leaseSeconds?: number;
  /** Job dispatcher; defaults to the registered-handler dispatch. */
  dispatch?: (job: JobRow) => Promise<void>;
}

export interface JobWorkerOptions<TDb> {
  outbox: Pick<
    JobOutbox<TDb, string>,
    "leaseJobs" | "renewJobLease" | "completeJob" | "failJob" | "reapStuckJobs"
  >;
  dispatch: (job: JobRow) => Promise<void>;
  /** The lease `loop` asks for and the heartbeat renews. Default the outbox's own (60s unless it says otherwise). */
  leaseSeconds?: number;
  /** Lease-renewal tick; must be well under the lease. Default 30s. */
  heartbeatMs?: number;
  /** The reaper runs at most this often. Default every cycle. */
  reapEveryMs?: number;
  /**
   * Run at the top of every cycle, before the reap and the lease (Fennec: a
   * settings read and its recurring enqueues). A throw is a loop error: logged,
   * then the poll interval, then the next cycle.
   */
  beforeCycle?: (db: TDb) => Promise<void>;
}

export interface JobWorker<TDb> {
  /**
   * Process one leased batch sequentially. The heartbeat renews the lease of
   * EVERY leased-but-not-yet-finished job in the batch — not just the one
   * whose handler is running — so a job queued behind a slow handler can never
   * exceed its lease, get reaped, and be double-dispatched by another worker.
   * A failed renewal means ownership was lost (reaped and re-leased
   * elsewhere): the job is dropped from local processing.
   */
  processBatch(dbx: TDb, jobs: JobRow[], opts?: ProcessBatchOptions): Promise<void>;
  /** Reap, lease, process, repeat — until `stop()`. */
  loop(db: TDb, workerId: string): Promise<void>;
  /** Stop leasing; in-flight jobs finish before `loop` resolves. */
  stop(): void;
}

export function createJobWorker<TDb>(options: JobWorkerOptions<TDb>): JobWorker<TDb> {
  const { outbox } = options;
  let running = true;

  async function processBatch(
    dbx: TDb,
    jobs: JobRow[],
    opts: ProcessBatchOptions = {},
  ): Promise<void> {
    const heartbeatMs = opts.heartbeatMs ?? options.heartbeatMs ?? HEARTBEAT_MS;
    // Undefined lets the outbox grant its own default.
    const leaseSeconds = opts.leaseSeconds ?? options.leaseSeconds;
    const dispatch = opts.dispatch ?? options.dispatch;

    // Leased but not yet completed/failed — the heartbeat's renewal set.
    const inFlight = new Map<string, JobRow>(jobs.map((j) => [j.id, j]));
    const heartbeat = setInterval(() => {
      for (const job of inFlight.values()) {
        void outbox
          .renewJobLease(dbx, job, new Date(), leaseSeconds)
          .then((renewed) => {
            // delete() is the guard against a renewal that resolves after the
            // job finished: only warn if the job was still in the batch.
            if (!renewed && inFlight.delete(job.id)) {
              console.warn(`[worker] lost lease for ${job.kind} (${job.id}), dropped from batch`);
            }
          })
          // Outside every try/catch: a transient Postgres error here was an
          // unhandled rejection, which Node turns into a process exit (Fennec
          // found it first). The next tick, or the reaper, sorts it out.
          .catch((err) => {
            console.warn(`[worker] lease renewal failed for ${job.kind} (${job.id}):`, err);
          });
      }
    }, heartbeatMs);

    try {
      for (const job of jobs) {
        if (!inFlight.has(job.id)) continue; // ownership lost while queued — another worker has it
        // The lease claim is already committed; the handler runs outside any DB transaction. Its outcome is settled
        // first and recorded after, so a database error while recording is never taken for the handler's own
        // failure, and never leaves the rest of the batch leased and untouched.
        let failure: { error: unknown } | null = null;
        try {
          await dispatch(job);
        } catch (err) {
          failure = { error: err };
        }
        inFlight.delete(job.id); // finished: stop renewing before the outcome is recorded
        try {
          if (failure === null) {
            const completed = await outbox.completeJob(dbx, job);
            if (completed) console.log(`[worker] done ${job.kind} (${job.id})`);
            else console.warn(`[worker] ownership lost, completion ignored for ${job.kind} (${job.id})`);
          } else {
            const err = failure.error;
            const failed = await outbox.failJob(dbx, job, err instanceof Error ? err.message : String(err), {
              retryAfterMs: retryAfterOf(err) || undefined,
            });
            if (!failed) console.warn(`[worker] ownership lost, failure ignored for ${job.kind} (${job.id})`);
            console.error(
              `[worker] FAIL ${job.kind} (${job.id}) attempt ${job.attempts}/${job.maxAttempts}:`,
              err instanceof Error ? err.message : err,
            );
          }
        } catch (recordErr) {
          // The lease is no longer renewed, so it lapses and the reaper sorts the job out, as for any lost worker.
          console.error(
            `[worker] could not record ${failure === null ? "completion" : "failure"} for ${job.kind} (${job.id}); the lease will lapse:`,
            recordErr,
          );
        }
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function loop(db: TDb, workerId: string): Promise<void> {
    console.log(`[worker] ${workerId} started`);
    let lastReap = -Infinity;

    while (running) {
      try {
        if (options.beforeCycle) await options.beforeCycle(db);

        if (Date.now() - lastReap >= (options.reapEveryMs ?? 0)) {
          const reaped = await outbox.reapStuckJobs(db);
          if (reaped > 0) console.warn(`[worker] reaped ${reaped} stuck job(s)`);
          lastReap = Date.now();
        }

        if (!running) break; // SIGTERM landed mid-cycle — don't lease a final batch
        const jobs = await outbox.leaseJobs(db, workerId, BATCH_SIZE, options.leaseSeconds);
        if (jobs.length === 0) {
          await sleep(POLL_INTERVAL_MS);
          continue;
        }

        await processBatch(db, jobs);
      } catch (err) {
        console.error("[worker] loop error:", err);
        await sleep(POLL_INTERVAL_MS);
      }
    }
  }

  function stop(): void {
    running = false;
  }

  return { processBatch, loop, stop };
}

export interface WorkerEntrypointOptions<TDb> {
  /** The product's `import.meta.url` — the entrypoint guard compares it to argv[1]. */
  moduleUrl: string;
  worker: JobWorker<TDb>;
  db: TDb;
  /** The postgres client, closed once the loop has drained. */
  sql: { end(opts: { timeout: number }): Promise<unknown> };
  /** Handler registration and boot-time enqueues; the loop starts when it resolves. */
  onBoot: () => Promise<unknown>;
}

/**
 * The worker process's outer shell, which Corsac and Pampas had written out
 * twice: the entrypoint guard, the worker id, the boot-then-loop chain, the
 * SIGTERM/SIGINT drain and the fatal-error exit. Only the handler
 * registrations and boot enqueues differ, and those are `onBoot`.
 *
 * A no-op unless this module IS the process entrypoint: `npm run worker`
 * (tsx lib/jobs/worker.ts) starts the loop, importing `processBatch` from a
 * test must not.
 */
export function runWorkerEntrypoint<TDb>(options: WorkerEntrypointOptions<TDb>): void {
  const { moduleUrl, worker, db, sql, onBoot } = options;
  if (!process.argv[1] || pathToFileURL(process.argv[1]).href !== moduleUrl) return;

  const workerId = `${hostname()}:${process.pid}`;
  const loopDone = onBoot().then(() => worker.loop(db, workerId));

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker] ${signal} received, draining...`);
    worker.stop(); // stop leasing; in-flight jobs finish before the loop exits
    await loopDone;
    await sql.end({ timeout: 5 });
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  loopDone.catch((err) => {
    console.error("[worker] fatal:", err);
    process.exit(1);
  });
}
