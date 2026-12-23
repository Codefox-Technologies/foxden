import { adminConnected, env } from "@/lib/config/env";

export function suiteEventsConfig(): { origin: string; secret: string } | null {
  const e = env();
  return adminConnected(e) ? { origin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET! } : null;
}
