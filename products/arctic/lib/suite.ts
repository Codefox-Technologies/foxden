/**
 * For an install in a suite that is not Codefox's. `SUITE_SIGNOUT_COOKIE`, off while unset, names the cookie
 * on the parent domain that carries the time of a sign-out. Signing out here ends the provider's session and
 * writes it; a broadcast newer than a session's sign-in ends that session. Pure: the proxy reads this.
 */

const SUITE_SIGNOUT_COOKIE_KEY = "SUITE_SIGNOUT_COOKIE";

/** Null when unset, or when it is not a valid cookie name. */
export function suiteSignoutCookie(env: Record<string, string | undefined> = process.env): string | null {
  const name = env[SUITE_SIGNOUT_COOKIE_KEY]?.trim();
  return name && /^[A-Za-z0-9_-]+$/.test(name) ? name : null;
}

/**
 * `meet.acme.ai` gives `.acme.ai`. Null for `localhost`, an IP or a bare apex, where the cookie stays
 * host-only.
 */
export function parentCookieDomain(host: string): string | null {
  const hostname = host.split(":")[0].toLowerCase();
  if (/^[\d.]+$/.test(hostname) || hostname.includes("[")) return null;
  const labels = hostname.split(".");
  return labels.length >= 3 ? `.${labels.slice(1).join(".")}` : null;
}

/** A session without `authedAt` is left alone: refusing it would sign everyone out for nothing. */
export function suiteSignedOut(broadcast: string | undefined, authedAt: unknown): boolean {
  if (!broadcast || typeof authedAt !== "number") return false;
  const at = Number(broadcast);
  return Number.isFinite(at) && at > authedAt;
}
