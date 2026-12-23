/**
 * Runs once per server process. Background work is the job worker's (lib/jobs/worker.ts), never this
 * process's.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // First: before this process admits a request it is registered with the updater and has read the fence once.
  const { startFence } = await import("@/lib/ops/fence");
  const fence = await startFence("app");
  if (fence) {
    const { installRequestAdmission } = await import("@/lib/ops/fence/http");
    installRequestAdmission(fence);
  }
  // Named once, never their values.
  const { warnIgnoredAiKeys } = await import("@/lib/ai/mode");
  warnIgnoredAiKeys();
  const { registerAppWriteHooks } = await import("@/lib/write-hooks");
  registerAppWriteHooks();
  const { liveRuntime, stopLiveOnSignal } = await import("@/lib/live/runtime");
  liveRuntime();
  // A stop signal ends every live stream, so `next start` exits at once instead of at the stop timeout.
  stopLiveOnSignal();
}
