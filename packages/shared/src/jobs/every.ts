/**
 * A periodic loop: run `fn` every `everyMs`, never two runs at once. For a
 * sweep that has no queue of its own to lease from (Pulse's object cleanup,
 * Slack nudges, factory dispatch and MCP producer). A durable job belongs in
 * the outbox (`./outbox.ts`) and its worker instead.
 *
 * Dependency-free on purpose, unlike `./worker.ts` (which loads the Drizzle
 * outbox): Pulse's API compiles each shared module it runs to CommonJS, and
 * this one needs nothing but timers.
 *
 * What every hand-written copy did, once: a tick that lands while the last run
 * is still going is skipped rather than queued, a throw is reported and the
 * loop carries on, and the timer can be unref'd so it never holds a process
 * open on its own.
 */

export interface RunEveryOptions {
  everyMs: number;
  /** Run once at once, before the first interval. Default false. */
  immediately?: boolean;
  /** Don't hold the process open for this timer. Default false. */
  unref?: boolean;
  /** A run threw. Default `console.error`. */
  onError?: (err: unknown) => void;
}

export interface EveryLoop {
  /** Run now, unless a run is already going (then resolves when that one does). */
  runNow(): Promise<void>;
  /** No more runs; resolves once a run in flight has finished. */
  stop(): Promise<void>;
}

export function runEvery(fn: () => Promise<unknown>, options: RunEveryOptions): EveryLoop {
  const onError = options.onError ?? ((err: unknown) => console.error("[every] run failed:", err));
  let current: Promise<void> | null = null;
  let stopped = false;

  function runNow(): Promise<void> {
    if (current) return current;
    if (stopped) return Promise.resolve();
    current = (async () => {
      try {
        await fn();
      } catch (err) {
        onError(err);
      } finally {
        current = null;
      }
    })();
    return current;
  }

  const timer = setInterval(() => void runNow(), options.everyMs);
  if (options.unref) timer.unref?.();
  if (options.immediately) void runNow();

  return {
    runNow,
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}
