/**
 * The Telnyx REST client. A non-2xx answer throws a `TelnyxApiError` with the status, so a caller can tell a 404 (`absent-now`) from a timeout or
 * a 5xx (`execution-unknown`). Only a 429 is retried: Telnyx's per-second limits are small (as low as 1/s on a TeXML call), and its gateway
 * refuses before the request reaches the service, so nothing was applied. The waits count inside the request's own timeout, so the executor's
 * send budgets hold. Only where asking again is safe: every GET, DELETE, PATCH and PUT, and a POST that says `retry: true`. Never a redirect, an
 * external origination or a recording start.
 */
export const TELNYX_API_ORIGIN = "https://api.telnyx.com";

export class TelnyxApiError extends Error {
  /** Digit runs of 6 or more are elided, so no number lands in a log. */
  constructor(readonly status: number, readonly path: string, readonly reason: string | null = null) { super(`telnyx_api_${status}`); }
}
/** A 4xx body's first error, bounded and with digit runs elided; null when it is not Telnyx's JSON error shape. */
export function providerReason(body: string): string | null {
  try {
    const e = (JSON.parse(body) as { errors?: Array<{ code?: unknown; title?: unknown; detail?: unknown }> }).errors?.[0];
    if (!e) return null;
    const text = [e.code, e.detail ?? e.title].filter(v => typeof v === "string" || typeof v === "number").join(" ");
    return text ? text.replace(/\d{6,}/g, "…").slice(0, 160) : null;
  } catch { return null; }
}
export const isNotFound = (error: unknown) => error instanceof TelnyxApiError && error.status === 404;

export interface TelnyxApi {
  /** `path` starts `/v2/`; `query` is appended as given (names such as `StartTime>` are Telnyx's own). */
  get<T = Record<string, unknown>>(path: string, query?: Record<string, string>): Promise<T>;
  /** `timeoutMs` replaces the client's default for this one request; `retry` lets a 429 be waited out (convergent only). */
  postForm<T = Record<string, unknown>>(path: string, form: Record<string, string>, opts?: { timeoutMs?: number; retry?: boolean }): Promise<T>;
  /** A relative `…_page_uri` the API returned, fetched on the same origin only. */
  getUri<T = Record<string, unknown>>(uri: string): Promise<T>;
  /** The telephony-credential endpoints take JSON. */
  postJson<T = Record<string, unknown>>(path: string, body: Record<string, unknown>, opts?: { retry?: boolean }): Promise<T>;
  patchJson<T = Record<string, unknown>>(path: string, body: Record<string, unknown>): Promise<T>;
  delete(path: string): Promise<void>;
  postText(path: string, opts?: { retry?: boolean }): Promise<string>;
  getBytes(path: string): Promise<Uint8Array>;
  /**
   * A `multipart/form-data` upload (Media Storage). A PUT replaces in place, so a 429 is waited out; a POST creates, so
   * it is not.
   */
  sendMultipart<T = Record<string, unknown>>(method: "POST" | "PUT", path: string, form: FormData): Promise<T>;
}

export const TELNYX_DEFAULT_TIMEOUT_MS = 2000;
/** A 429 is waited out at most twice: three requests in all. */
const RATE_LIMIT_ATTEMPTS = 3;
/** A wait longer than this is not a rate-limit window but an outage: the 429 is the answer. */
const RATE_LIMIT_MAX_WAIT_MS = 2000;
/** A retry is sent only if this much of the request's time budget is left after its wait. */
const MIN_ATTEMPT_MS = 250;

/** How long a 429 asks us to wait: `Retry-After` (seconds or an HTTP date), else `x-ratelimit-reset` (seconds), else 1 s. */
function rateLimitWaitMs(headers: Headers, now: number): number {
  const after = headers.get("retry-after");
  if (after) {
    const seconds = Number(after);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(after);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = Number(headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? reset * 1000 : 1000;
}

const elide = (path: string) => path.split("?")[0].replace(/\/(v3:)?[0-9A-Za-z_-]{20,}/g, "/:id");

export interface TelnyxApiConfig {
  apiKey: string; base?: string; timeoutMs?: number;
  now?: () => number; sleep?: (ms: number) => Promise<void>; jitterMs?: () => number;
  onRateLimited?: (info: { method: string; path: string; waitMs: number; attempt: number }) => void;
}

export function telnyxApi(config: TelnyxApiConfig): TelnyxApi {
  const origin = (config.base ?? TELNYX_API_ORIGIN).replace(/\/$/, "");
  const timeoutMs = config.timeoutMs ?? TELNYX_DEFAULT_TIMEOUT_MS;
  const now = config.now ?? Date.now;
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  // Up to 100 ms, so two passes limited together do not ask again together.
  const jitter = config.jitterMs ?? (() => Math.floor(Math.random() * 100));
  const reportLimited = config.onRateLimited ?? (({ method, path, waitMs, attempt }) =>
    console.warn(`[cape] Telnyx 429 on ${method} ${elide(path)}: asking again in ${waitMs} ms (attempt ${attempt} of ${RATE_LIMIT_ATTEMPTS})`));
  async function send<T>(path: string, init: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: string | FormData; json?: boolean;
    read?: "json" | "text" | "bytes" | "none"; timeoutMs?: number; retry?: boolean }): Promise<T> {
    if (!path.startsWith("/v2/")) throw new Error("telnyx_api_path_refused");
    const read = init.read ?? "json";
    const retry = init.retry ?? init.method !== "POST";
    const deadline = now() + (init.timeoutMs ?? timeoutMs);
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${origin}${path}`, { method: init.method, body: init.body, redirect: "error", cache: "no-store",
        signal: AbortSignal.timeout(Math.max(1, deadline - now())),
        headers: { authorization: `Bearer ${config.apiKey}`, accept: read === "text" ? "text/plain" : "application/json",
          ...(typeof init.body === "string" ? { "content-type": init.json ? "application/json" : "application/x-www-form-urlencoded" } : {}) } });
      if (res.status === 429 && retry && attempt < RATE_LIMIT_ATTEMPTS) {
        const wait = rateLimitWaitMs(res.headers, now());
        await res.body?.cancel();
        if (wait <= RATE_LIMIT_MAX_WAIT_MS) {
          const waitMs = Math.ceil(wait) + jitter();
          if (now() + waitMs + MIN_ATTEMPT_MS <= deadline) {
            reportLimited({ method: init.method, path, waitMs, attempt });
            await sleep(waitMs);
            continue;
          }
        }
        throw new TelnyxApiError(429, path.split("?")[0]);
      }
      if (!res.ok) {
        // A 4xx says why (bounded read); anything else is cancelled unread, as before.
        const reason = res.status >= 400 && res.status < 500 ? providerReason((await res.text().catch(() => "")).slice(0, 4096)) : (await res.body?.cancel(), null);
        throw new TelnyxApiError(res.status, path.split("?")[0], reason);
      }
      if (read === "none") { await res.body?.cancel(); return undefined as T; }
      if (read === "bytes") return new Uint8Array(await res.arrayBuffer()) as T;
      return (read === "text" ? await res.text() : await res.json()) as T;
    }
  }
  const qs = (query?: Record<string, string>) => query && Object.keys(query).length ? `?${new URLSearchParams(query)}` : "";
  return {
    get: (path, query) => send(`${path}${qs(query)}`, { method: "GET" }),
    postForm: (path, form, opts) => send(path, { method: "POST", body: new URLSearchParams(form).toString(), timeoutMs: opts?.timeoutMs, retry: opts?.retry }),
    // Telnyx's TeXML `next_page_uri` names `…/Calls.json?…`, which 404s; the same path without `.json` answers.
    getUri: uri => send(uri.replace(/\.json(\?|$)/, "$1"), { method: "GET" }),
    postJson: (path, body, opts) => send(path, { method: "POST", body: JSON.stringify(body), json: true, retry: opts?.retry }),
    patchJson: (path, body) => send(path, { method: "PATCH", body: JSON.stringify(body), json: true }),
    delete: path => send(path, { method: "DELETE", read: "none" }),
    postText: (path, opts) => send(path, { method: "POST", read: "text", retry: opts?.retry }),
    getBytes: path => send(path, { method: "GET", read: "bytes" }),
    sendMultipart: (method, path, form) => send(path, { method, body: form }),
  };
}
