/**
 * Cross-origin POST guard for the cookie-setting auth routes.
 *
 * **What it prevents: cross-site form submission against sign-in (login-CSRF /
 * session fixation).** The session cookie is SameSite=Lax, which stops the
 * *victim's* cookie riding a cross-site POST, but does nothing to stop an
 * attacker's cross-origin form from planting a Set-Cookie: a victim silently
 * signed into the attacker's account then works under it.
 *
 * A state-changing POST is rejected when it carries an Origin that is not this
 * instance. What happens when the Origin is absent (or the literal `"null"`)
 * is the one thing the two products decide differently, so it is a parameter
 * rather than a default:
 *
 * - `"allow"` — a missing Origin passes. Same-origin GET→form posts and
 *   non-browser callers omit it; the check only fires on a present, foreign
 *   Origin.
 * - `"fetch-metadata"` — a missing or opaque (`"null"`) Origin passes only
 *   when Fetch Metadata says the request is same-origin or user-initiated.
 *   Strictly tighter, and it rejects browsers that send neither header.
 *
 * Header values are passed in, not a Request, so a server component reading
 * `next/headers` shares this definition. No Next import lives here.
 */

export type MissingOriginPolicy = "allow" | "fetch-metadata";

export function isSameOrigin(
  headers: { origin: string | null; secFetchSite?: string | null },
  baseUrl: string,
  onMissingOrigin: MissingOriginPolicy,
): boolean {
  const { origin } = headers;
  // `"null"` is an opaque origin (a sandboxed frame, some redirects). Under
  // `"allow"` it falls through to the URL parse below and is rejected there;
  // only the Fetch Metadata policy gives it a second chance.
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
