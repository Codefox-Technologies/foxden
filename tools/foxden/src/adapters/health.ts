/**
 * The health probe: one GET against a manifest's `health.url`, and the settle
 * loop `restart` and `init` gate on; each of them once carried a drifting copy.
 * Pure over `fetchImpl`/`sleep`/`now`. The version comes back exactly as the
 * box said it: the caller that PRINTS it runs `stripEscapes`, the report line
 * is the trust boundary, not this. The answer carries the parsed body for
 * `ok`/`db`; `probeReachable` is the same GET without the JSON step.
 */

export interface HealthAnswer {
  ok: boolean;
  /** `versionField` off the body, when the answer was ok and it was a string. */
  version: string | null;
  /** The parsed body when ok and an object, so `body.ok`/`db` needs no refetch. */
  body: Record<string, unknown> | null;
}

const DOWN: HealthAnswer = { ok: false, version: null, body: null };

/** One GET; null when refused, timed out or thrown. The timer is always cleared. */
async function getWithTimeout(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Did `url` answer 2xx within `timeoutMs`? The body is not read. */
export async function probeReachable(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<boolean> {
  const res = await getWithTimeout(fetchImpl, url, timeoutMs);
  return res !== null && res.ok;
}

/** One GET. Never throws: refused, slow or malformed is `ok: false`. */
export async function probeHealth(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  versionField: string,
): Promise<HealthAnswer> {
  const res = await getWithTimeout(fetchImpl, url, timeoutMs);
  if (res === null || !res.ok) return DOWN;
  try {
    const parsed = (await res.json()) as unknown;
    const body = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const value = body?.[versionField];
    return { ok: true, version: typeof value === "string" ? value : null, body };
  } catch {
    return DOWN;
  }
}

/** What "healthy" means, once: a 2xx whose JSON body says so. The shared readiness route answers `{ok:true,version}`
 * at 200 and `{ok:false}` at 503 (`packages/shared/src/http/health.ts`, Arctic, Corsac, Pampas); a product with its own
 * controller may answer `{status:"ok",version,...}` at 200. Both read as up, so the body check costs a real product
 * nothing; what it refuses is a 200 from something that is not the product: a proxy's page, a placeholder on the
 * port. */
export function bodyHealthy(body: Record<string, unknown> | null): boolean {
  return body?.ok === true || body?.status === "ok";
}

export function isHealthy(answer: HealthAnswer): boolean {
  return answer.ok && bodyHealthy(answer.body);
}

export interface WaitHealthyOptions {
  /** Answers in a row before "up". A failure resets the streak, so a flapper
   * runs the clock out. */
  consecutive: number;
  /** Between probes. */
  intervalMs: number;
  /** For the whole wait. */
  timeoutMs: number;
  /** For each probe. */
  fetchTimeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Told the attempt number (from 1) before each probe. */
  onAttempt?: (attempt: number) => void;
}

export interface WaitHealthyResult {
  healthy: boolean;
  /** The last answer's version. */
  version: string | null;
  elapsedMs: number;
}

/** Probes until `consecutive` healthy answers land in a row or `timeoutMs` runs out. */
export async function waitHealthy(
  fetchImpl: typeof fetch,
  url: string,
  versionField: string,
  opts: WaitHealthyOptions,
): Promise<WaitHealthyResult> {
  let attempt = 1;
  opts.onAttempt?.(attempt);
  const started = opts.now();
  let health = await probeHealth(fetchImpl, url, opts.fetchTimeoutMs, versionField);
  let streak = isHealthy(health) ? 1 : 0;
  while (streak < opts.consecutive && opts.now() - started < opts.timeoutMs) {
    await opts.sleep(opts.intervalMs);
    attempt++;
    opts.onAttempt?.(attempt);
    health = await probeHealth(fetchImpl, url, opts.fetchTimeoutMs, versionField);
    streak = isHealthy(health) ? streak + 1 : 0;
  }
  return { healthy: streak >= opts.consecutive, version: health.version, elapsedMs: opts.now() - started };
}
