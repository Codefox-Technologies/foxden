/**
 * With WORKER_IN_APP=1 (the deploy compose file's default) the job worker runs in this process; otherwise the
 * `worker` service owns the queue.
 * Node runtime only, never during `next build`, and not awaited: `register()` must return quickly. The module is
 * imported inside the guard so the edge bundle never sees Node-only code.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { workerInApp } = await import("@codefox/shared/jobs/worker.ts");
  if (!workerInApp()) return;
  const { startInApp } = await import("@/lib/jobs/worker");
  startInApp();
}
