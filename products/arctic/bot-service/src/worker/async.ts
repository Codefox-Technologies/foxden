/**
 * These never reject on purpose: they run on teardown and polling paths, where a rejection would mask the real
 * error or strand a worker holding its slot.
 */

export function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
    p.then(() => resolve(), () => resolve()).finally(() => clearTimeout(t));
  });
}

/** `fallback` when `p` rejects or times out. */
export function withTimeoutResult<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    t.unref?.();
    p.then(resolve, () => resolve(fallback)).finally(() => clearTimeout(t));
  });
}

/**
 * `release` is told true when `settled` finished in time, a rejection included. Never rejects, `release`
 * included.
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

/** Never rejects: an abort is an expected outcome here. */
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
