/**
 * The session cookie's attributes and browser horizon — the sibling of
 * `oauth-state-cookie.ts`, for the long-lived cookie rather than the
 * ten-minute one. Corsac and Pampas had the same four attributes and the same
 * horizon written twice; the NAME of the cookie and the `secure` decision stay
 * in the product, because one is per product and the other is per deployment.
 *
 * No Next import: a caller passes the result to whatever sets cookies.
 */

/**
 * The cookie outlives the session on purpose: rolling renewal moves the DB
 * expiry, so the DB is the sole validity authority. 400 days is the browser
 * ceiling (Chrome caps cookie lifetimes there).
 */
export const SESSION_COOKIE_HORIZON_MS = 400 * 24 * 60 * 60 * 1000;

export function sessionCookieOptions(secure: boolean): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
} {
  return {
    httpOnly: true,
    // `lax`, not `strict`: the cookie must ride the top-level GET a user
    // arrives on from a link or an OAuth callback.
    sameSite: "lax",
    secure,
    path: "/",
  };
}

/** What `serializeCookie` writes: the option objects this package returns, plus the two ways a cookie ends. */
export type CookieAttributes = {
  httpOnly?: boolean;
  sameSite?: "lax";
  secure?: boolean;
  path?: string;
  maxAge?: number;
  expires?: Date;
};

/**
 * A `Set-Cookie` value from the option objects the shared auth kit returns
 * (they carry no Next import). The kit's own routes hand those objects to
 * Next's `cookies()` jar; a product that answers with raw `set-cookie`
 * headers serializes through here, so the attributes' spelling and order
 * (`HttpOnly; Path; SameSite=Lax; Expires; Max-Age; Secure`) exist once.
 * Culpeo carried this builder by hand earlier; the byte-for-byte
 * output is its old one, because a changed attribute order is still a
 * changed cookie header to anything that parses them.
 */
export function serializeCookie(name: string, value: string, options: CookieAttributes): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.path) parts.push(`Path=${options.path}`);
  if (options.sameSite) parts.push("SameSite=Lax");
  if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}
