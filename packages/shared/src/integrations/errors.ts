/**
 * One vocabulary for "a Google or Microsoft API call failed", so a caller decides
 * what to do from `kind` and never from a status code it has to remember.
 *
 * Before this, Fennec threw `GoogleApiError` and `GraphApiError` (status + a
 * message), Arctic string-matched `429` out of a message (`detectRateLimit`),
 * and each retried on its own idea of "transient". The kinds:
 *
 * - `auth_revoked`: the access token was refused (401). With a stored refresh
 *   token the next move is a refresh (`freshAccessToken`); a refresh that is
 *   itself refused for good is `OAuthNeedsReconnectError`, not this.
 * - `forbidden`: the token is valid and the answer is no (403 that is not a
 *   quota): a scope the person never consented to, an API switched off in the
 *   project, a delegation the admin has not granted. Retrying cannot help.
 * - `rate_limited`: 429, or a 403 whose reason is a quota. Retry after the wait.
 * - `transient`: 5xx, a timeout, a dropped connection. Retry.
 * - `not_found`: 404 or 410: the thing is gone (a deleted event, a message the
 *   mailbox no longer has). Often a normal answer, so it has a kind of its own.
 * - `invalid`: any other 4xx. The request was wrong; fix the caller.
 *
 * Dependency-free: no `process.env`, no Next.
 */

export type ProviderName = "google" | "microsoft";

export type ProviderErrorKind =
  | "auth_revoked"
  | "forbidden"
  | "rate_limited"
  | "transient"
  | "not_found"
  | "invalid";

/** The kinds a retry can fix. */
export const RETRYABLE_KINDS: ReadonlySet<ProviderErrorKind> = new Set(["rate_limited", "transient"]);

export class ProviderApiError extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly kind: ProviderErrorKind,
    /** 0 when no response arrived (a timeout or a dropped connection). */
    readonly status: number,
    /** The provider's own reason (`rateLimitExceeded`, `ErrorItemNotFound`), when it sent one. */
    readonly reason: string | null,
    /** The wait the provider asked for, in milliseconds. */
    readonly retryAfterMs: number | undefined,
    message: string,
  ) {
    super(message);
    this.name = "ProviderApiError";
  }

  get retryable(): boolean {
    return RETRYABLE_KINDS.has(this.kind);
  }
}

const GOOGLE_QUOTA_REASONS = /^(rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded|RESOURCE_EXHAUSTED)$/;

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date. Undefined when absent or unreadable. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** The provider's own error code out of a response body (Google's `error.errors[0].reason` or `error.status`, Graph's `error.code`). */
export function providerReason(provider: ProviderName, body: string): string | null {
  try {
    const doc = JSON.parse(body) as { error?: unknown };
    const err = doc.error;
    if (typeof err === "string") return err.slice(0, 80);
    if (!err || typeof err !== "object") return null;
    const e = err as { code?: unknown; status?: unknown; errors?: Array<{ reason?: unknown }> };
    if (provider === "google") {
      const reason = e.errors?.[0]?.reason;
      if (typeof reason === "string") return reason.slice(0, 80);
      return typeof e.status === "string" ? e.status.slice(0, 80) : null;
    }
    return typeof e.code === "string" ? e.code.slice(0, 80) : null;
  } catch {
    return null;
  }
}

/** Which kind a response is. Pure: status, the provider's reason, nothing else. */
export function classifyStatus(provider: ProviderName, status: number, reason: string | null): ProviderErrorKind {
  if (status === 401) return "auth_revoked";
  if (status === 429) return "rate_limited";
  if (status === 403) return provider === "google" && reason && GOOGLE_QUOTA_REASONS.test(reason) ? "rate_limited" : "forbidden";
  if (status === 404 || status === 410) return "not_found";
  if (status >= 500 || status === 408) return "transient";
  return "invalid";
}

/** Build the error for a non-2xx response. The message leads with the status, as the old callers' string matches expect. */
export function errorFromResponse(
  provider: ProviderName,
  res: { status: number; headers?: { get(name: string): string | null } },
  url: string,
  body: string,
): ProviderApiError {
  const reason = providerReason(provider, body);
  const label = provider === "google" ? "Google API" : "Microsoft Graph";
  return new ProviderApiError(
    provider,
    classifyStatus(provider, res.status, reason),
    res.status,
    reason,
    parseRetryAfter(res.headers?.get("retry-after")),
    `${label} ${res.status} for ${url.split("?")[0]}: ${body.slice(0, 300)}`,
  );
}

/** A timeout or a dropped connection: no response, so `status` is 0 and the call is worth retrying. */
export function errorFromThrown(provider: ProviderName, err: unknown, url: string): ProviderApiError | null {
  if (err instanceof ProviderApiError) return err;
  if (!(err instanceof Error)) return null;
  const transport = err.name === "TimeoutError" || err.name === "AbortError" || err instanceof TypeError;
  if (!transport) return null;
  const label = provider === "google" ? "Google API" : "Microsoft Graph";
  return new ProviderApiError(provider, "transient", 0, null, undefined, `${label} unreachable for ${url.split("?")[0]}: ${err.message}`);
}
