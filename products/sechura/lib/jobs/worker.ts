import { createJobWorker, runWorkerEntrypoint, type JobWorker } from "@codefox/shared/jobs/worker.ts";
import { env } from "@/lib/config/env";
import { getDb, pgClient } from "@/lib/db/client";
import { fenceGate, startFence, processGate } from "@/lib/ops/fence";
import { registerAppWriteHooks } from "@/lib/write-hooks";
import { startMailIntake } from "@/lib/inbound/email/imap";
import { storableError } from "@/lib/ops/log";
import { warnIgnoredAiKeys } from "@/lib/ai/mode";
import { dispatchJob as dispatchRaw } from "./handlers";

/** No statement parameters may reach last_error. */
const dispatchJob: typeof dispatchRaw = (...args) => dispatchRaw(...args).catch((e: unknown) => { throw storableError(e); });
import { bookRecurring } from "./recurring";
import { registerAllHandlers } from "./register";
import { enqueueJob, JOB_WAKE_CHANNEL, jobOutboxQueue, type DbOrTx, type JobQueue } from "./service";

/**
 * One loop per queue, woken by NOTIFY on sechura_jobs (the 5 s poll is the backstop). Safe to run several
 * worker processes. With the maintenance fence on, each loop leases nothing under a fence, which is
 * acknowledged only once its current turn has finished.
 */
export function queueWorker(queue: JobQueue, dispatch = dispatchJob): JobWorker<DbOrTx> {
  return createJobWorker<DbOrTx>({
    outbox: jobOutboxQueue,
    dispatch,
    queues: [queue],
    wake: { channel: JOB_WAKE_CHANNEL, listen: (ch, fn) => pgClient().listen(ch, fn) },
    ...(env().SECHURA_FENCE_DIR ? { gate: processGate } : {}),
  });
}

/**
 * `SECHURA_COMPUTE_CONCURRENCY`, default 2 (1 to 16). Loops lease disjoint jobs and two recalculations of
 * one record serialise on its row lock, so side-by-side loops are safe.
 */
export function computeConcurrency(env: Record<string, string | undefined> = process.env): number {
  const raw = env.SECHURA_COMPUTE_CONCURRENCY;
  const n = raw === undefined || raw.trim() === "" ? 2 : Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`SECHURA_COMPUTE_CONCURRENCY must be a whole number ≥ 1, got "${raw}"`);
  return Math.min(n, 16);
}

/**
 * `SECHURA_AI_CONCURRENCY`, default 2 (1 to 16). The caps (lib/ai/quota.ts) bound how many calls there
 * are, not this.
 */
export function aiConcurrency(env: Record<string, string | undefined> = process.env): number {
  const raw = env.SECHURA_AI_CONCURRENCY;
  const n = raw === undefined || raw.trim() === "" ? 2 : Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`SECHURA_AI_CONCURRENCY must be a whole number ≥ 1, got "${raw}"`);
  return Math.min(n, 16);
}

let stopping = false;

export function sechuraWorker(dispatch = dispatchJob, computeLoops = computeConcurrency(), aiLoops = aiConcurrency()): JobWorker<DbOrTx> {
  const dflt = queueWorker("default", dispatch);
  const compute = Array.from({ length: computeLoops }, () => queueWorker("compute", dispatch));
  const documents = queueWorker("documents", dispatch);
  const ai = Array.from({ length: aiLoops }, () => queueWorker("ai", dispatch));
  return {
    processBatch: dflt.processBatch,
    loop: async (db, workerId) => {
      await Promise.all([
        dflt.loop(db, `${workerId}:default`), ...compute.map((c, i) => c.loop(db, `${workerId}:compute${i}`)), documents.loop(db, `${workerId}:documents`),
        ...ai.map((a, i) => a.loop(db, `${workerId}:ai${i}`)),
      ]);
      // Only once every loop has drained: a fence raised during shutdown still waits for the last job.
      await fenceGate()?.stop();
    },
    stop: () => {
      stopping = true;
      dflt.stop();
      for (const c of compute) c.stop();
      documents.stop();
      for (const a of ai) a.stop();
    },
  };
}

/** Write hooks too: an import's createRecord fires them here. */
export async function onWorkerBoot(): Promise<void> {
  warnIgnoredAiKeys();
  registerAppWriteHooks();
  registerAllHandlers();
  const db = getDb();
  await bookRecurring(db);
  await enqueueJob(db, "conversion.expand_history", { reason: "boot" });
  await enqueueJob(db, "compute.recalc", { sweep: true }, { queue: "compute" });
  const intake = startMailIntake();
  process.once("SIGTERM", () => void intake.stop());
}

/**
 * `onWorkerBoot` runs as admitted work: a new build starts fenced, so its boot writes wait until the fence
 * comes down, or the process is told to stop.
 */
export async function bootWorker(): Promise<void> {
  await startFence("worker");
  while (!stopping) {
    if ((await processGate.admit(onWorkerBoot)).admitted) return;
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

const worker = sechuraWorker();

export const { processBatch } = worker;

runWorkerEntrypoint({ moduleUrl: import.meta.url, worker, db: getDb(), sql: pgClient(), onBoot: bootWorker });
