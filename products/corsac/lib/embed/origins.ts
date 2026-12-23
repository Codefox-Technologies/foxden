/**
 * The allowlist is exact origins (scheme, host, port), never a wildcard. Empty means nobody may frame the
 * page.
 */
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";

/**
 * Null when it is not a bare http(s) origin. Refuses wildcards, paths, queries, credentials, and plain http
 * except on localhost: a network attacker could frame the ceremony through an http host app.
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

/** Invalid entries are dropped, duplicates collapsed. */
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

/** Exact match, after normalising: `https://App.example/` matches `https://app.example`. */
export function isAllowedOrigin(
  candidate: string | null | undefined,
  allowlist: readonly string[],
): boolean {
  if (!candidate) return false;
  const origin = normalizeOrigin(candidate);
  return origin !== null && allowlist.includes(origin);
}

/** The one path family that may be framed. */
export function isSigningPath(pathname: string): boolean {
  return pathname === "/sign" || pathname.startsWith("/sign/");
}

/**
 * Every path denies framing. `/sign/*` with a non-empty allowlist gets `frame-ancestors` for exactly those
 * origins and drops X-Frame-Options, which cannot express an allowlist and would veto it.
 */
export function framingHeaders(
  pathname: string,
  allowlist: readonly string[],
): Record<string, string> {
  const framing = isSigningPath(pathname) && allowlist.length > 0 ? { allow: allowlist } : "deny";
  return securityHeaderMap({ framing });
}
