/**
 * `FENNEC_WORKER_IN_SERVER` is `1` or `true`, any case. No imports here, so `instrumentation.ts` loads the
 * worker's code only when it is on.
 */
export function workerInServer(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.FENNEC_WORKER_IN_SERVER ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

/**
 * With the codes Next's own handler leaves with. For a server started with `NEXT_MANUAL_SIG_HANDLE` whose
 * worker is off: with nothing to drain, a signal must still end it.
 */
export function exitOnSignals(): void {
  process.once("SIGTERM", () => process.exit(143));
  process.once("SIGINT", () => process.exit(130));
}
