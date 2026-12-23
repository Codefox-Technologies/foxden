/** The cookie's name and `secure` stay in the product. No Next import. */

/**
 * Outlives the session on purpose: renewal moves the DB expiry, and the DB is the sole validity authority. 400
 * days is Chrome's ceiling.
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
    // `lax`, not `strict`: the cookie must ride the top-level GET from a link or an OAuth callback.
    sameSite: "lax",
    secure,
    path: "/",
  };
}

/** This package's option objects, plus the two ways a cookie ends. */
export type CookieAttributes = {
  httpOnly?: boolean;
  sameSite?: "lax";
  secure?: boolean;
  path?: string;
  maxAge?: number;
  expires?: Date;
};

/**
 * For a product that answers with raw `set-cookie` headers. Keep the attributes' spelling and order: a changed
 * order is a changed header to anything that parses it.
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
