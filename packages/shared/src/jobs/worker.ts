/**
 * The poll loop, the batch processor with its lease heartbeat and the process entrypoint. Storage is
 * `./outbox.ts`. Multiple workers are safe.
 */

import { hostname } from "node:os";
import { pathToFileURL } from "node:url";

import type { AdmissionGate } from "./drain.ts";
import type { JobOutbox, JobRow } from "./outbox.ts";
import { retryAfterOf } from "./retry.ts";

const POLL_INTERVAL_MS = 5_000;
/** How many jobs `loop` leases a cycle when the worker names no `batchSize`. */
const BATCH_SIZE = 10;
const HEARTBEAT_MS = 30_000;

export type JobHandler = (payload: Record<string, unknown>, job: JobRow) => Promise<void>;

/** Handlers run in the worker, outside any DB transaction. */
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

/**
 * The product passes its driver's own (postgres-js: `(channel, fn) => sql.listen(channel, fn)`), so this package
 * stays driver-agnostic.
 */
export type WakeListen = (
  channel: string,
  onNotify: (payload: string) => void,
) => Promise<{ unlisten: () => Promise<unknown> }>;

export interface JobWorkerOptions<TDb> {
  outbox: Pick<
    JobOutbox<TDb, string>,
    "leaseJobs" | "renewJobLease" | "completeJob" | "failJob" | "reapStuckJobs"
  > & Partial<Pick<JobOutbox<TDb, string>, "releaseJob">>;
  dispatch: (job: JobRow) => Promise<void>;
  /** The lease `loop` asks for and the heartbeat renews. Default the outbox's own (60s unless it says otherwise). */
  leaseSeconds?: number;
  /** Lease-renewal tick; must be well under the lease. Default 30s. */
  heartbeatMs?: number;
  /** The reaper runs at most this often. Default every cycle. */
  reapEveryMs?: number;
  /** How many jobs `loop` leases a cycle, run one after another. Default `BATCH_SIZE`, 10. */
  batchSize?: number;
  /**
   * Only these kinds are leased; omitted, any. Two worker processes must each name theirs, so neither leases a job
   * it has no handler for.
   */
  kinds?: readonly string[];
  /** Restrict leases by queue as well as kind. Requires a queue column. */
  queues?: readonly string[];
  /** A queue notification interrupts the idle poll. Polling still recovers missed notifications. */
  wake?: { channel: string; listen: WakeListen };
  /** Admit each cycle as one unit. On close, refund leases for unstarted jobs if supported. */
  gate?: AdmissionGate;
  /**
   * Run at the top of every cycle, before the reap and the lease. A throw is logged, then the poll interval, then
   * the next cycle.
   */
  beforeCycle?: (db: TDb) => Promise<void>;
}

export interface JobWorker<TDb> {
  /**
   * One batch, sequentially. The heartbeat renews EVERY unfinished job in the batch, not just the running one, or a
   * job behind a slow handler would lapse and be dispatched twice. A failed renewal means ownership was lost: the
   * job is dropped here.
   */
  processBatch(dbx: TDb, jobs: JobRow[], opts?: ProcessBatchOptions): Promise<void>;
  /** Reap, lease, process, repeat — until `stop()`. */
  loop(db: TDb, workerId: string): Promise<void>;
  /** Stop leasing; in-flight jobs finish before `loop` resolves. */
  stop(): void;
}

export function createJobWorker<TDb>(options: JobWorkerOptions<TDb>): JobWorker<TDb> {
  const { outbox, queues, wake, gate } = options;
  let running = true;
  /** Ends the current idle wait early; set only while one is in progress. */
  let endIdle: (() => void) | null = null;
  /** A matching NOTIFY arrived while no idle wait was in progress. */
  let notified = false;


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
            // delete() guards against a renewal that resolves after the job finished.
            if (!renewed && inFlight.delete(job.id)) {
              console.warn(`[worker] lost lease for ${job.kind} (${job.id}), dropped from batch`);
            }
          })
          // Without this a transient Postgres error is an unhandled rejection, which ends the process. The next tick, or the
          // reaper, sorts it out.
          .catch((err) => {
            console.warn(`[worker] lease renewal failed for ${job.kind} (${job.id}):`, err);
          });
      }
    }, heartbeatMs);

    try {
      for (const job of jobs) {
        if (!inFlight.has(job.id)) continue; // ownership lost while queued — another worker has it
        if (gate?.closed() && outbox.releaseJob) {
          // A job not yet started is not admitted work: hand it back with its attempt refunded.
          inFlight.delete(job.id);
          if (!(await outbox.releaseJob(dbx, job))) {
            console.warn(`[worker] ownership lost, release ignored for ${job.kind} (${job.id})`);
          }
          continue;
        }
        // The handler runs outside any DB transaction. Its outcome is settled first and recorded after, so a database
        // error while recording is never taken for the handler's failure and never leaves the rest of the batch leased.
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

  /**
   * The poll interval, cut short by a matching NOTIFY or by `stop()`. A NOTIFY that landed while the loop was busy
   * is remembered in `notified`, so it is not missed.
   */
  function idle(ms: number): Promise<void> {
    if (!running) return Promise.resolve(); // stop() landed while busy: no wait left to end
    if (notified) {
      notified = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(finish, ms);
      function finish(): void {
        clearTimeout(timer);
        endIdle = null;
        notified = false;
        resolve();
      }
      endIdle = finish;
    });
  }

  async function loop(db: TDb, workerId: string): Promise<void> {
    console.log(`[worker] ${workerId} started`);
    const listener = wake
      ? await wake.listen(wake.channel, (payload) => {
          if (queues && payload && !queues.includes(payload)) return;
          notified = true;
          endIdle?.();
        })
      : null;
    let lastReapAt = Number.NEGATIVE_INFINITY;

    /** One turn: reap, lease, process. "stopped" = stop() landed mid-turn. */
    async function turn(): Promise<"stopped" | "empty" | "done"> {
      if (options.beforeCycle) await options.beforeCycle(db);
      if (Date.now() - lastReapAt >= (options.reapEveryMs ?? (wake ? POLL_INTERVAL_MS : 0))) {
        const reaped = await outbox.reapStuckJobs(db);
        if (reaped > 0) console.warn(`[worker] reaped ${reaped} stuck job(s)`);
        lastReapAt = Date.now();
      }

      if (!running) return "stopped";
      const jobs = await outbox.leaseJobs(
        db, workerId, options.batchSize ?? BATCH_SIZE, options.leaseSeconds, options.kinds,
        ...(queues ? [{ queues }] : []),
      );
      if (jobs.length === 0) return "empty";

      await processBatch(db, jobs);
      return "done";
    }

    try {
      while (running) {
        try {
          let outcome: "stopped" | "empty" | "done" | "closed";
          if (gate) {
            // The idle wait stays outside the admitted turn: a drain must not wait out a poll interval.
            const admitted = await gate.admit(turn);
            outcome = admitted.admitted ? admitted.value : "closed";
          } else {
            outcome = await turn();
          }
          if (outcome === "stopped") break;
          if (outcome === "empty" || outcome === "closed") {
            await idle(POLL_INTERVAL_MS);
          }
        } catch (err) {
          console.error("[worker] loop error:", err);
          await sleep(POLL_INTERVAL_MS);
        }
      }
    } finally {
      await listener?.unlisten();
    }
  }

  function stop(): void {
    running = false;
    endIdle?.();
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
 * A worker process's outer shell: boot, loop, SIGTERM/SIGINT drain, exit on a fatal error. A no-op unless this
 * module IS the process entrypoint, so a test may import it.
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

/** `WORKER_IN_APP` is `1` or `true`, any case. Anything else leaves the separate `worker` container in charge. */
export function workerInApp(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.WORKER_IN_APP ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export interface InProcessWorkerOptions<TDb> {
  worker: JobWorker<TDb>;
  db: TDb;
  /** Handler registration and boot-time enqueues, as for `runWorkerEntrypoint`. Retried while it throws. */
  onBoot: () => Promise<unknown>;
  /** Wait between boot attempts. Default 10 s. */
  bootRetryMs?: number;
}

export interface InProcessWorker {
  /** False when a worker was already started in this process (a second `register()` call, a hot reload). */
  started: boolean;
  /** Resolves once the loop has drained after `stop()`. */
  done: Promise<void>;
  /** Stop leasing and unhook the signals; in-flight jobs finish before `done` resolves. */
  stop(): void;
}

const IN_PROCESS_KEY = Symbol.for("codefox.jobs.inProcessWorker");

/**
 * The job worker inside a long-lived server process, from `instrumentation.ts`'s `register()`. Do not await
 * `done`: `register()` must return quickly.
 * It owns nothing of the process: signals only stop the worker, it never closes the database or exits, and a
 * failing `onBoot` is logged and retried. A job cut off by the exit keeps its lease until it lapses, and
 * `reapStuckJobs` puts it back. A `globalThis` slot keeps a module loaded twice to one loop.
 */
export function startWorkerInProcess<TDb>(options: InProcessWorkerOptions<TDb>): InProcessWorker {
  const slot = globalThis as unknown as Record<symbol, InProcessWorker | undefined>;
  const existing = slot[IN_PROCESS_KEY];
  if (existing) return { ...existing, started: false };

  const { worker, db, onBoot } = options;
  const bootRetryMs = options.bootRetryMs ?? 10_000;
  const workerId = `${hostname()}:${process.pid}`;
  let stopped = false;
  let wake: (() => void) | undefined;

  const onSignal = (signal: string) => () => {
    console.log(`[worker] ${signal} received, no longer leasing`);
    stop();
  };
  const onTerm = onSignal("SIGTERM");
  const onInt = onSignal("SIGINT");

  function stop(): void {
    if (stopped) return;
    stopped = true;
    worker.stop();
    wake?.();
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
  }

  async function run(): Promise<void> {
    while (!stopped) {
      try {
        await onBoot();
        break;
      } catch (err) {
        console.error(`[worker] boot failed, retrying in ${bootRetryMs} ms:`, err);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, bootRetryMs);
          t.unref?.();
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
        wake = undefined;
      }
    }
    if (!stopped) await worker.loop(db, workerId);
  }

  process.once("SIGTERM", onTerm);
  process.once("SIGINT", onInt);

  const handle: InProcessWorker = {
    started: true,
    stop,
    done: run().catch((err) => {
      console.error("[worker] in-process loop ended:", err);
    }),
  };
  slot[IN_PROCESS_KEY] = handle;
  return handle;
}
