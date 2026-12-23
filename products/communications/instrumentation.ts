/**
 * With WORKER_IN_APP=1 (the deploy compose's default) the worker loops run in this process; unset or 0, the separate
 * `worker` service owns them. Never both: two Slack sockets would answer every event twice.
 * Node runtime only, never during `next build`, and not awaited: `register()` must return quickly.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { workerInApp } = await import("@codefox/shared/jobs/worker.ts");
  if (!workerInApp()) return;
  const { startWorkerInApp } = await import("@/lib/worker/loops");
  startWorkerInApp();
}
