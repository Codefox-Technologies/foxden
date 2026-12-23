import "server-only";

/**
 * The access feed, the MCP audit rail, the LLM gateway and the signed admin routes all read this pair here, so
 * they cannot disagree. Not cached: settings change `process.env` at runtime.
 */
export function adminFeed(): { origin: string; secret: string } | null {
  const origin = process.env.CODEFOX_AUTH_ORIGIN;
  const secret = process.env.CODEFOX_AUTH_FEED_SECRET;
  return origin && secret ? { origin, secret } : null;
}
