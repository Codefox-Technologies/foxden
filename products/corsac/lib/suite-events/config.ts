import { env } from "@/lib/config/env";

/**
 * Where the suite event feed goes, or null when this box has no Admin. The same
 * gate as the MCP audit rail (`lib/mcp/directives.ts`): both the console's origin
 * and Corsac's feed secret, read per call so setting them plus a restart is all
 * it takes. Null means nothing is written and nothing is flushed.
 */
export function suiteEventsConfig(): { origin: string; secret: string } | null {
  const e = env();
  return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET
    ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET }
    : null;
}
