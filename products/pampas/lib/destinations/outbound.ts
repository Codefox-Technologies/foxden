import {
  DEFAULT_RESPONSE_MAX_BYTES,
  type LookupFn,
  OutboundBlockedError,
  type OutboundPolicy,
  parsePrivateTargets,
  type PrivateTargets,
  type ResolvedAddress,
  resolveOutboundAddresses,
  pinnedGet as sharedPinnedGet,
  pinnedPost as sharedPinnedPost,
} from "@codefox/shared/net/outbound.ts";
import { env } from "@/lib/config/env";

/**
 * Pampas' outbound policy over the suite guard
 * (`@codefox/shared/net/outbound.ts`, which Corsac's webhook delivery also
 * wears): every destination URL is vetted at registration AND again at send
 * time (DNS can change between the two), and the socket dials exactly the
 * vetted addresses — fetch() was ruled out because its independent DNS
 * lookup reopens the rebinding TOCTOU the guard exists to close.
 *
 * Pampas tightens Corsac's rules: https-only and default-port-only in
 * production, multicast in the block list, and hostname-shape refusals
 * (single-label, .internal/.local/.localhost, localhost) in every
 * environment. OUTBOUND_ALLOW_PRIVATE is an e2e test seam that bypasses
 * every refusal; it never appears in any compose file. This module is where
 * the environment is read — the shared guard takes the policy as an
 * argument and reads none.
 */

export const OUTBOUND_TIMEOUT_MS = 10_000;
/** Never buffer more than this from an endpoint's response. */
export const RESPONSE_MAX_BYTES = DEFAULT_RESPONSE_MAX_BYTES;
/** Never buffer more than this from an imported document. */
export const DOCUMENT_MAX_BYTES = 8 * 1024 * 1024;

/** Every refusal throws this; admin actions map it to { error: "webhook_url_blocked" }. */
export { OutboundBlockedError };
export type { LookupFn, ResolvedAddress };

/**
 * The private hosts a delivery may reach: the operator's list (`SUITE_EVENTS_PRIVATE_TARGETS`, Corsac's and Admin's
 * setting, in the same words) and the host of this server's own FENNEC_ORIGIN, which the installer writes, not a URL
 * a member typed. On a box whose names resolve to a private address (internal TLS, a LAN) every response for Fennec
 * was refused as non-routable (soft-launch test). Every other host keeps the guard. A malformed list
 * stops the process at boot (lib/config/env.ts).
 */
export function privateTargetsFrom(e: { FENNEC_ORIGIN?: string | undefined; SUITE_EVENTS_PRIVATE_TARGETS?: string | undefined }): PrivateTargets | undefined {
  let fennec = "";
  try {
    fennec = e.FENNEC_ORIGIN ? new URL(e.FENNEC_ORIGIN).hostname : "";
  } catch {
    // lib/config/env.ts refuses a malformed URL at boot.
  }
  return parsePrivateTargets([e.SUITE_EVENTS_PRIVATE_TARGETS, fennec].filter(Boolean).join(" ")).targets ?? undefined;
}

function policy(lookup?: LookupFn): OutboundPolicy {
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
    requireDefaultPort: production,
  };
}

/**
 * Outbound guard: neither the host literal nor ANY resolved A/AAAA address
 * may fall in a private/special range (one private address in a
 * round-robin set rejects the lot). IP-literal hosts never touch DNS.
 * Returns the vetted addresses — delivery MUST dial exactly these (never a
 * second, independent lookup: DNS alternating public/private answers would
 * otherwise pass the check and rebind the connection). The lookup is
 * injectable so tests can pin resolution.
 */
export async function resolveOutboundUrl(
  url: string,
  lookup?: LookupFn,
): Promise<ResolvedAddress[]> {
  return resolveOutboundAddresses(url, policy(lookup));
}

/** Check-only form of resolveOutboundUrl (registration-time validation). */
export async function assertOutboundUrl(url: string, lookup?: LookupFn): Promise<void> {
  await resolveOutboundUrl(url, lookup);
}

/**
 * POST `body` to `url`, dialing ONLY the vetted `address`. The response is
 * capped at RESPONSE_MAX_BYTES and redirects are returned, never followed
 * — see the shared module for both.
 */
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

/**
 * GET a document after resolving and vetting its URL, then dial only the
 * vetted address. Redirects are refused rather than followed so every
 * destination passes the same outbound guard.
 */
export async function pinnedGet(args: {
  url: string | URL;
  lookup?: LookupFn;
  timeoutMs?: number;
}): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const rawUrl = args.url.toString();
  const addresses = await resolveOutboundUrl(rawUrl, args.lookup);
  const address = addresses[0]?.address;
  if (!address) throw new OutboundBlockedError("outbound host did not resolve");

  return sharedPinnedGet({
    url: new URL(rawUrl),
    address,
    headers: {},
    timeoutMs: args.timeoutMs ?? OUTBOUND_TIMEOUT_MS,
    timeoutLabel: "outbound request",
    maxBytes: DOCUMENT_MAX_BYTES,
    refuseRedirects: () => new OutboundBlockedError("outbound redirects are not allowed"),
  });
}
