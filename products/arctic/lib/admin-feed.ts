import "server-only";

/**
 * Arctic's link to Admin: its origin and the per-app feed secret, or null when
 * either is unset. One reader for every caller — the access feed, the MCP audit
 * rail, the LLM gateway and the two signed admin routes all sign with this pair,
 * so they cannot disagree about whether the link is configured.
 *
 * Read on every call, not cached: tests and the in-app settings change
 * `process.env` at runtime.
 */
export function adminFeed(): { origin: string; secret: string } | null {
  const origin = process.env.CODEFOX_AUTH_ORIGIN;
  const secret = process.env.CODEFOX_AUTH_FEED_SECRET;
  return origin && secret ? { origin, secret } : null;
}
