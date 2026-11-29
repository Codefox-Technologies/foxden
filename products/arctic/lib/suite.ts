/**
 * The suite this install belongs to, when that suite is not Codefox's.
 *
 * The case that made it: Acme meet (`meet.acme.ai`). Acme's people live in
 * Acme's suite (AcmeCRM at acme.ai, AcmeLegal and the CRM inside it), all
 * signing in through one identity provider, and signing out of Meet left the
 * provider's shared session up, so the next click signed straight back in,
 * while signing out of AcmeCRM left Meet open.
 *
 * `SUITE_SIGNOUT_COOKIE`, off while unset, names the cookie the suite
 * broadcasts a sign-out on (Acme: `acme_logout`, a millisecond timestamp on the
 * parent domain — pmc's `apps/frontend/src/components/auth/suiteSession.ts`).
 * Set, signing out here ends the OIDC provider's session too (its
 * end_session_endpoint, `lib/oidc-logout.ts`) and broadcasts, and a
 * broadcast newer than a session's sign-in ends that session
 * (`suiteSignedOut`).
 *
 * Pure on purpose: the middleware reads `SUITE_SIGNOUT_COOKIE` at the edge.
 */

export const SUITE_SIGNOUT_COOKIE_KEY = "SUITE_SIGNOUT_COOKIE";

/** The broadcast cookie's name, or null. A name that is not a cookie token is ignored. */
export function suiteSignoutCookie(env: Record<string, string | undefined> = process.env): string | null {
  const name = env[SUITE_SIGNOUT_COOKIE_KEY]?.trim();
  return name && /^[A-Za-z0-9_-]+$/.test(name) ? name : null;
}

/**
 * The parent domain a broadcast is written on: `meet.acme.ai` →
 * `.acme.ai`. Null for a host with nothing above it to share with
 * (`localhost`, an IP, a bare apex), where the cookie stays host-only.
 */
export function parentCookieDomain(host: string): string | null {
  const hostname = host.split(":")[0].toLowerCase();
  if (/^[\d.]+$/.test(hostname) || hostname.includes("[")) return null;
  const labels = hostname.split(".");
  return labels.length >= 3 ? `.${labels.slice(1).join(".")}` : null;
}

/**
 * Did the suite sign out after this session signed in? A session minted
 * before `authedAt` existed has none and is left alone — it renews within a
 * day under an external directory, and refusing it would sign everyone out
 * once on deploy for no reason.
 */
export function suiteSignedOut(broadcast: string | undefined, authedAt: unknown): boolean {
  if (!broadcast || typeof authedAt !== "number") return false;
  const at = Number(broadcast);
  return Number.isFinite(at) && at > authedAt;
}
