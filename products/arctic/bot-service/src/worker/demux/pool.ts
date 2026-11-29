/**
 * Bounded async pool for utterance STT jobs (bursts during
 * crosstalk queue and add latency instead of exhausting CPU). Fire-and-forget
 * by design: the lane submits and moves on; failures are counted, never
 * propagated — one bad utterance must not affect its neighbors.
 */
export interface WorkerPool {
  /** Queue a job. The returned promise settles (never rejects — failures are
   * counted) once the job has run, so callers can chain ordering on it. */
  submit(job: () => Promise<void>): Promise<void>;
  drain(): Promise<void>;
  stats(): { completed: number; failed: number; peakActive: number; peakQueued: number };
}

export function createWorkerPool(concurrency: number): WorkerPool {
  const limit = Math.max(1, Math.floor(concurrency));
  const queue: Array<() => Promise<void>> = [];
  let active = 0;
  let completed = 0;
  let failed = 0;
  let peakActive = 0;
  let peakQueued = 0;
  const idleWaiters: Array<() => void> = [];

  const maybeSettle = (): void => {
    if (active === 0 && queue.length === 0) {
      while (idleWaiters.length) idleWaiters.shift()!();
    }
  };

  const pump = (): void => {
    while (active < limit && queue.length > 0) {
      const job = queue.shift()!;
      active += 1;
      peakActive = Math.max(peakActive, active);
      void job()
        .then(
          () => {
            completed += 1;
          },
          () => {
            failed += 1;
          }
        )
        .finally(() => {
          active -= 1;
          pump();
          maybeSettle();
        });
    }
  };

  return {
    submit(job) {
      let settle!: () => void;
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      // finally() passes the outcome through, so the pump's failed counter
      // still sees a rejection while `settled` itself never rejects.
      queue.push(() => job().finally(settle));
      peakQueued = Math.max(peakQueued, queue.length);
      pump();
      return settled;
    },
    drain() {
      if (active === 0 && queue.length === 0) return Promise.resolve();
      return new Promise<void>((resolve) => idleWaiters.push(resolve));
    },
    stats: () => ({ completed, failed, peakActive, peakQueued }),
  };
}
