/**
 * With WORKER_IN_APP=1 the job worker runs in this process; unset, a separate `worker` service owns the queue.
 * Not awaited: `register()` must return quickly. Imported inside the guard (the worker uses `node:os`) so the
 * edge bundle never sees Node-only code.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { workerInApp } = await import("@codefox/shared/jobs/worker.ts");
  if (!workerInApp()) return;
  const { startInApp } = await import("@/lib/jobs/worker");
  startInApp();
}
