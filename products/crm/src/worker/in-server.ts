import { startWorkerInProcess } from "@codefox/shared/jobs/worker.ts";
import { db, sql } from "@/db/client";
import { createFennecWorker, drainWithin, startProducers } from "./run";

/**
 * The job worker inside the web app's process, for the suite container; off unless
 * `FENNEC_WORKER_IN_SERVER` is on. Next's own SIGTERM handler exits as soon as its HTTP server closes,
 * which would kill a job in hand, so this runs only with `NEXT_MANUAL_SIG_HANDLE` set. SIGTERM here stops
 * leasing, flushes the producers, waits for the job in hand (`SHUTDOWN_GRACE_MS`), closes the pool and
 * exits. A second signal exits at once.
 */

/**
 * Refuses without `NEXT_MANUAL_SIG_HANDLE`: Next would exit under a running job and leave its ten-minute
 * lease held.
 */
export function startWorkerInServer(env: Record<string, string | undefined> = process.env): boolean {
  if (!env.NEXT_MANUAL_SIG_HANDLE) {
    console.error("[worker] FENNEC_WORKER_IN_SERVER needs NEXT_MANUAL_SIG_HANDLE=true (Next would exit under a running job); the worker is not started");
    return false;
  }
  const worker = createFennecWorker();
  const handle = startWorkerInProcess({ worker, db, onBoot: async () => {} });
  if (!handle.started) return false;
  const producers = startProducers();
  console.log("[worker] running inside the web app");

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      console.warn(`[worker] second ${signal}, exiting now`);
      process.exit(1);
    }
    shuttingDown = true;
    console.log(`[worker] ${signal} received, draining...`);
    handle.stop();
    await producers.stop();
    await drainWithin(handle.done);
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  return true;
}
