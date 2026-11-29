/**
 * Embedded signing: which origins may frame `/sign/*`, and the headers that
 * follow from it. Pure, so the proxy, the signing-url route, the settings
 * action and the ceremony page all ask the same questions of the same code.
 *
 * The rule that matters: the allowlist is exact origins (scheme, host, port),
 * never a wildcard, never `*`. An empty list means nobody may frame the page.
 */
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";

/**
 * Reduce one entry to a canonical origin, or null when it is not a bare
 * http(s) origin. Refuses wildcards, paths, queries, credentials and plain
 * http for anything but localhost (a host app served over http would let a
 * network attacker frame the ceremony).
 */
export function normalizeOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.includes("*")) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  if (value.replace(/\/+$/, "").toLowerCase() !== url.origin) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"))
    return url.origin;
  return null;
}

/** Parse a comma, space or newline separated list. Invalid entries are dropped, duplicates collapsed. */
export function parseOriginList(raw: string | readonly string[] | null | undefined): string[] {
  if (!raw) return [];
  const parts = typeof raw === "string" ? raw.split(/[\s,]+/) : raw;
  const out = new Set<string>();
  for (const part of parts) {
    const origin = normalizeOrigin(part);
    if (origin) out.add(origin);
  }
  return [...out];
}

/** The first entry a list refuses, for an admin-facing message; null when all are fine. */
export function firstInvalidOrigin(raw: string): string | null {
  for (const part of raw.split(/[\s,]+/)) if (part && !normalizeOrigin(part)) return part;
  return null;
}

/** Exact match of a candidate against the allowlist. The candidate is normalised first, so `https://App.example/` matches `https://app.example`. */
export function isAllowedOrigin(
  candidate: string | null | undefined,
  allowlist: readonly string[],
): boolean {
  if (!candidate) return false;
  const origin = normalizeOrigin(candidate);
  return origin !== null && allowlist.includes(origin);
}

/** True for the one path family that may be framed. */
export function isSigningPath(pathname: string): boolean {
  return pathname === "/sign" || pathname.startsWith("/sign/");
}

/**
 * The security headers for a page. Every path denies framing (both the modern
 * CSP directive and the legacy header, for browsers that only read the
 * latter); `/sign/*` with a non-empty allowlist swaps in `frame-ancestors`
 * for exactly those origins and drops X-Frame-Options, which cannot express
 * an allowlist and would otherwise veto it. The rest of the baseline (HSTS,
 * nosniff, referrer, permissions) is the suite's, from the shared builder.
 */
export function framingHeaders(
  pathname: string,
  allowlist: readonly string[],
): Record<string, string> {
  const framing = isSigningPath(pathname) && allowlist.length > 0 ? { allow: allowlist } : "deny";
  return securityHeaderMap({ framing });
}
