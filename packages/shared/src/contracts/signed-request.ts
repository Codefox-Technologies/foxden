/** It imports nothing, so any contract may use it. */
export const TIMESTAMP_HEADER = "x-codefox-timestamp";

export const DEFAULT_MAX_SKEW_SECONDS = 300;

/**
 * Required: single-flight polls sit on every request path, so a hung identity service would stall the whole app.
 * Same value as `ASSERTION_HTTP_TIMEOUT_MS`.
 */
export const FEED_HTTP_TIMEOUT_MS = 5_000;

/**
 * A GET has no body, so the signature covers timestamp + full path/query, or a header replays against another
 * cursor. The server must build the identical string.
 */
export function feedSigningPayload(timestamp: string, pathWithQuery: string): string {
  return `${timestamp}.${pathWithQuery}`;
}
