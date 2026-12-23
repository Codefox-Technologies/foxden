import { env } from "@/lib/config/env";

/** Null when this box has no Admin: then nothing is written and nothing is flushed. Read per call. */
export function suiteEventsConfig(): { origin: string; secret: string } | null {
  const e = env();
  return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET
    ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET }
    : null;
}
