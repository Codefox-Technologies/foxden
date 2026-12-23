/**
 * Prevents login-CSRF: SameSite=Lax does nothing to stop an attacker's cross-origin form from planting a
 * Set-Cookie, signing a victim into the attacker's account.
 * When the Origin is absent:
 * - `"allow"`: it passes; only a present, foreign Origin is refused.
 * - `"fetch-metadata"`: an absent or `"null"` one passes only when Fetch Metadata says same-origin or
 * user-initiated. Tighter, and it rejects browsers that send neither header.
 */

export type MissingOriginPolicy = "allow" | "fetch-metadata";

export function isSameOrigin(
  headers: { origin: string | null; secFetchSite?: string | null },
  baseUrl: string,
  onMissingOrigin: MissingOriginPolicy,
): boolean {
  const { origin } = headers;
  // `"null"` is an opaque origin (a sandboxed frame, some redirects). Under `"allow"` the URL parse below rejects
  // it.
  const missing = !origin || (origin === "null" && onMissingOrigin === "fetch-metadata");
  if (missing) {
    if (onMissingOrigin === "allow") return true;
    const site = headers.secFetchSite;
    return site === "same-origin" || site === "none";
  }
  try {
    return new URL(origin as string).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}
