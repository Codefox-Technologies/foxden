import { env } from "@/lib/config/env";
import { DomainError } from "@/lib/core/errors";
import { loadVapidKeys, type VapidKeys } from "./vapid";

const g = globalThis as unknown as { __sechuraPushKeys?: VapidKeys | null };

export function pushKeys(): VapidKeys | null {
  if (g.__sechuraPushKeys !== undefined) return g.__sechuraPushKeys;
  const e = env();
  g.__sechuraPushKeys = e.PUSH_VAPID_PUBLIC_KEY && e.PUSH_VAPID_PRIVATE_KEY
    ? loadVapidKeys({ publicKey: e.PUSH_VAPID_PUBLIC_KEY, privateKey: e.PUSH_VAPID_PRIVATE_KEY, subject: e.PUSH_VAPID_SUBJECT || e.BASE_URL })
    : null;
  return g.__sechuraPushKeys;
}
export const pushConfigured = (): boolean => pushKeys() !== null;

/**
 * The address arrives from the page, so the server only ever calls a known push service: anything else is
 * refused when it is saved and again when it is sent to, and the send still goes through the egress guard.
 */
const PUSH_HOSTS: ReadonlyArray<RegExp> = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge on Android, Opera, Samsung Internet, Brave
  /^jmt17\.google\.com$/, // Google's too: Chromium builds, Debian's among them
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^web\.push\.apple\.com$/, // Safari (macOS 13+, iOS 16.4+ home-screen apps)
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge on Windows (WNS)
];
export const ENDPOINT_MAX = 1000;

export function checkEndpoint(raw: unknown): URL {
  const bad = () => new DomainError("validation", "That isn't a browser push address.", { field: "endpoint" });
  if (typeof raw !== "string" || raw.length > ENDPOINT_MAX) throw bad();
  let u: URL;
  try { u = new URL(raw); } catch { throw bad(); }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) throw bad();
  if (!PUSH_HOSTS.some((h) => h.test(u.hostname.toLowerCase()))) throw bad();
  return u;
}
