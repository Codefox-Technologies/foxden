/**
 * Wait primitives shared across the worker — and, for the timeout helpers, by
 * the server-side camera-beat fan-out (src/debugBeat.ts), which bounds each
 * worker's page call for the same reason. They are deliberately unrejectable:
 * they run on teardown and polling paths, where a rejection would either mask
 * the error that actually ended the call or strand a worker still holding its
 * concurrency slot.
 */

/** Resolve when `p` settles or after `ms`, whichever is first. Never rejects. */
export function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
    p.then(() => resolve(), () => resolve()).finally(() => clearTimeout(t));
  });
}

/** Resolve with `p`'s value, or `fallback` when it rejects or times out. */
export function withTimeoutResult<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    t.unref?.();
    p.then(resolve, () => resolve(fallback)).finally(() => clearTimeout(t));
  });
}

/**
 * Run `release` once `settled` settles or `ms` pass, whichever is first, and
 * resolve when it has finished. `release` is told which it was: true when
 * `settled` got there in time (a rejection counts, it has finished too).
 * Never rejects, `release` included: it runs on the teardown path.
 */
export async function releaseAfter(
  settled: Promise<unknown>,
  ms: number,
  release: (inTime: boolean) => void | Promise<void>,
): Promise<void> {
  const inTime = await withTimeoutResult(
    settled.then(() => true, () => true),
    ms,
    false,
  );
  try {
    await release(inTime);
  } catch {
    /* see the header: never rejects */
  }
}

/**
 * Resolve after `ms`, or the moment `signal` aborts — whichever is first. Never
 * rejects: on these paths an abort is an expected outcome, not an error. `signal`
 * is optional so callers that only sometimes have one (the join modules, whose
 * own `signal` is a trailing optional) can pass theirs straight through.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
