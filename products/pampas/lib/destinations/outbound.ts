import {
  DEFAULT_RESPONSE_MAX_BYTES,
  type LookupFn,
  OutboundBlockedError,
  type OutboundPolicy,
  parsePrivateTargets,
  type PrivateTargets,
  type ResolvedAddress,
  resolveOutboundAddresses,
  pinnedPost as sharedPinnedPost,
} from "@codefox/shared/net/outbound.ts";
import { env } from "@/lib/config/env";

/**
 * Every destination URL is vetted at registration and again at send time, because DNS can change between the two, and
 * the socket dials exactly the vetted addresses. Never fetch(): its own DNS lookup would reopen the rebinding hole.
 * OUTBOUND_ALLOW_PRIVATE is a test seam that bypasses every refusal and must not appear in a compose file.
 */

export const OUTBOUND_TIMEOUT_MS = 10_000;
/** Never buffer more than this from an endpoint's response. */
export const RESPONSE_MAX_BYTES = DEFAULT_RESPONSE_MAX_BYTES;
/** The largest reference document someone may upload to draft a form from. */
export const DOCUMENT_MAX_BYTES = 8 * 1024 * 1024;

/** Every refusal throws this; admin actions map it to { error: "webhook_url_blocked" }. */
export { OutboundBlockedError };
export type { LookupFn, ResolvedAddress };

/**
 * FENNEC_ORIGIN's host is allowed because the installer writes it, not a member. It is needed on a box whose names
 * resolve to a private address.
 */
export function privateTargetsFrom(e: {
  FENNEC_ORIGIN?: string | undefined;
  GROWTH_ORIGIN?: string | undefined;
  SUITE_EVENTS_PRIVATE_TARGETS?: string | undefined;
}): PrivateTargets | undefined {
  const host = (origin: string | undefined) => {
    try {
      return origin ? new URL(origin).hostname : "";
    } catch {
      // lib/config/env.ts refuses a malformed URL at boot.
      return "";
    }
  };
  // The suite peers a delivery goes to may sit on the same private network: Fennec, and any other peer a destination names.
  return parsePrivateTargets([
    e.SUITE_EVENTS_PRIVATE_TARGETS,
    host(e.FENNEC_ORIGIN),
    host(e.GROWTH_ORIGIN),
  ].filter(Boolean).join(" ")).targets ?? undefined;
}

/**
 * True when `url` is at exactly the origin (scheme, host and port) of a product this server's own settings pair it
 * with. Only there may a delivery use a non-default port. The same host on any other port stays refused: a person who
 * edits forms can type a webhook, and must not reach another service of that machine with it.
 */
export function isPairedOrigin(
  url: string,
  e: {
    FENNEC_ORIGIN?: string | undefined;
    GROWTH_ORIGIN?: string | undefined;
  },
): boolean {
  const originOf = (value: string | undefined) => (value && URL.canParse(value) ? new URL(value).origin : null);
  const asked = originOf(url);
  if (!asked) return false;
  return [
    e.FENNEC_ORIGIN,
    e.GROWTH_ORIGIN,
  ].some((peer) => originOf(peer) === asked);
}

function policy(url: string, lookup?: LookupFn): OutboundPolicy {
  const production = env().NODE_ENV === "production";
  return {
    privateTargets: privateTargetsFrom(env()),
    subject: "outbound",
    lookup,
    // Test seam (e2e against local endpoints): resolve with no refusals.
    // Only "1" opens it: "0" or "false" written to be safe must never switch every refusal off.
    allowPrivate: env().OUTBOUND_ALLOW_PRIVATE === "1",
    blockMulticast: true,
    refuseNonPublicHostnames: true,
    requireHttps: production,
    requireDefaultPort: production && !isPairedOrigin(url, env()),
  };
}

/**
 * One private address in a set rejects the lot. Delivery must dial exactly the returned addresses: DNS alternating
 * public and private answers would pass the check and rebind the connection.
 */
export async function resolveOutboundUrl(
  url: string,
  lookup?: LookupFn,
): Promise<ResolvedAddress[]> {
  return resolveOutboundAddresses(url, policy(url, lookup));
}

/** Check-only form of resolveOutboundUrl (registration-time validation). */
export async function assertOutboundUrl(url: string, lookup?: LookupFn): Promise<void> {
  await resolveOutboundUrl(url, lookup);
}

/** Redirects are returned, never followed. */
export function pinnedPost(args: {
  url: URL;
  address: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs?: number;
}): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return sharedPinnedPost({
    ...args,
    timeoutMs: args.timeoutMs ?? OUTBOUND_TIMEOUT_MS,
    timeoutLabel: "outbound request",
    maxBytes: RESPONSE_MAX_BYTES,
  });
}
