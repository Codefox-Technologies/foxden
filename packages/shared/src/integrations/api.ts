/**
 * The one HTTP call every Google and Microsoft API client makes: a bearer token,
 * a deadline, the shared retry policy, and `ProviderApiError` for every failure.
 *
 * Not a general fetch wrapper. It knows two providers and refuses to send a
 * token anywhere else: `assertProviderUrl` checks the origin, which also guards
 * a paging link the provider handed back (`@odata.nextLink`, `nextPageToken`
 * URLs) from steering a bearer token off-origin.
 */
import { retryDelayMs, type RetryPolicy } from "../jobs/retry.ts";
import { errorFromResponse, errorFromThrown, type ProviderName } from "./errors.ts";

/** The hosts a token may be sent to, per provider. */
export const PROVIDER_ORIGINS: Record<ProviderName, readonly string[]> = {
  google: [
    "https://www.googleapis.com",
    "https://gmail.googleapis.com",
    "https://people.googleapis.com",
    "https://admin.googleapis.com",
    "https://meet.googleapis.com",
  ],
  microsoft: ["https://graph.microsoft.com"],
};

/**
 * What the products' hand-rolled loops did, written once: up to four attempts,
 * 300 ms doubling with jitter, and a provider's Retry-After honoured as the floor.
 */
export const PROVIDER_API_RETRY: RetryPolicy = { baseMs: 300, capMs: 15_000, jitter: 0.5, honourRetryAfter: true, maxAttempts: 4 };

/** For a call that must fail fast or must not repeat (an interactive panel read, an event insert). */
export const NO_RETRY: RetryPolicy = { baseMs: 0, maxAttempts: 1 };

/** A hung socket has no deadline of its own (undici waits 300 s); a healthy call is far under this. */
export const PROVIDER_API_TIMEOUT_MS = 30_000;

export interface ProviderCallOptions {
  /** Default GET. */
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /** Sent as JSON. */
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Ends the call early (a caller that gave up); a streamed body is ended by it too. */
  signal?: AbortSignal;
  /** Pass `{ maxAttempts: 1 }` to make a call that must not repeat. */
  retry?: RetryPolicy;
  fetch?: typeof fetch;
  /** For tests: replaces the wait between attempts. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export function assertProviderUrl(provider: ProviderName, url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${provider} API URL is not a URL: ${url.slice(0, 80)}`);
  }
  if (!PROVIDER_ORIGINS[provider].includes(parsed.origin)) {
    throw new Error(`${provider} API URL is off-origin (${parsed.origin}); a token is not sent there`);
  }
  return parsed;
}

/**
 * GET/POST a provider API and parse the JSON answer. An empty 2xx body (a 204)
 * parses to `null`. Retries `rate_limited` and `transient` failures on
 * `retry`; everything else throws on the first attempt.
 */
export function providerJson<T>(
  provider: ProviderName,
  url: string,
  accessToken: string,
  opts: ProviderCallOptions = {},
): Promise<T> {
  return providerCall(provider, url, accessToken, opts, async (res) => {
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  });
}

/** `providerJson` for an answer that is not JSON, such as a photo. */
export function providerBytes(
  provider: ProviderName,
  url: string,
  accessToken: string,
  opts: ProviderCallOptions = {},
): Promise<ArrayBuffer> {
  return providerCall(provider, url, accessToken, opts, (res) => res.arrayBuffer());
}

/**
 * `providerJson` for an answer too big to hold (a file download): returns the live 2xx `Response` with its body
 * unread. The deadline covers reaching the response headers only, so a multi-GB body is never cut at 30 s; the
 * caller's `signal` ends it. Retries happen only before a body byte is handed back, and a failure uses the same
 * `ProviderApiError` classification as `providerJson`.
 */
export async function providerStream(
  provider: ProviderName,
  url: string,
  accessToken: string,
  opts: ProviderCallOptions = {},
): Promise<Response> {
  assertProviderUrl(provider, url);
  const doFetch = opts.fetch ?? ((u, init) => fetch(u, init));
  const policy = opts.retry ?? PROVIDER_API_RETRY;
  const attempts = Math.max(1, policy.maxAttempts ?? 1);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    opts.signal?.throwIfAborted();
    const ctl = new AbortController();
    const onAbort = () => ctl.abort(opts.signal!.reason);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(
      () => ctl.abort(Object.assign(new Error("response headers deadline"), { name: "TimeoutError" })),
      opts.timeoutMs ?? PROVIDER_API_TIMEOUT_MS,
    );
    try {
      const res = await doFetch(url, {
        method: opts.method ?? "GET",
        headers: { Authorization: `Bearer ${accessToken}`, ...(opts.headers ?? {}) },
        signal: ctl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw errorFromResponse(provider, res, url, await res.text().catch(() => ""));
      // The listener stays: it is what lets the caller's signal end the body read.
      return res;
    } catch (raw) {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      // The caller gave up: not a transport failure, and not worth another attempt.
      if (opts.signal?.aborted) throw raw;
      const err = errorFromThrown(provider, raw, url);
      if (!err) throw raw;
      if (!err.retryable || attempt >= attempts) throw err;
      await sleep(retryDelayMs(policy, attempt, { retryAfterMs: err.retryAfterMs, random: opts.random }));
    }
  }
}

async function providerCall<T>(
  provider: ProviderName,
  url: string,
  accessToken: string,
  opts: ProviderCallOptions,
  read: (res: Response) => Promise<T>,
): Promise<T> {
  assertProviderUrl(provider, url);
  const doFetch = opts.fetch ?? ((u, init) => fetch(u, init));
  const policy = opts.retry ?? PROVIDER_API_RETRY;
  const attempts = Math.max(1, policy.maxAttempts ?? 1);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? PROVIDER_API_TIMEOUT_MS);
    const deadline = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
    try {
      const res = await doFetch(url, {
        method: opts.method ?? "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts.headers ?? {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        signal: deadline,
      });
      if (!res.ok) throw errorFromResponse(provider, res, url, await res.text().catch(() => ""));
      return await read(res);
    } catch (raw) {
      // The caller gave up: not a transport failure, and not worth another attempt.
      if (opts.signal?.aborted) throw raw;
      const err = errorFromThrown(provider, raw, url);
      if (!err) throw raw;
      if (!err.retryable || attempt >= attempts) throw err;
      await sleep(retryDelayMs(policy, attempt, { retryAfterMs: err.retryAfterMs, random: opts.random }));
    }
  }
}

/** A bounded concurrency map: Gmail caps concurrent requests per user, so an unbounded `Promise.all` trips 429 on a large window. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}
