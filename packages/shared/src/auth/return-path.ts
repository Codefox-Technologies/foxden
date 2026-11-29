import { oauthCookieOptions } from "./oauth-state-cookie.ts";

/**
 * Where a signed-out visitor was headed, carried through sign-in and back.
 *
 * The route is: the page guard reads the path this request was for (set by the
 * product's proxy under `REQUEST_PATH_HEADER`) and redirects to
 * `/login?next=<path>`; the login page hands `next` to the password form and to
 * the central sign-in start route; the start route parks it in a short-lived
 * httpOnly cookie across the round trip to Codefox Admin; the callback lands
 * there instead of the product home.
 *
 * **Every hop re-validates with `safeReturnPath`.** The value came from a URL
 * or a cookie a browser holds, and a redirect straight after authentication is
 * exactly where an open redirect does the most harm. Only a same-origin
 * relative path survives; anything else is `null`, and the caller falls back to
 * its own home.
 */

/** The request header a product's proxy sets to the path being requested. */
export const REQUEST_PATH_HEADER = "x-codefox-request-path";

const MAX_LENGTH = 2048;
const PROBE_ORIGIN = "http://return-path.invalid";

/**
 * `raw` as a same-origin relative path (`/documents/doc_1?tab=audit`), or
 * `null`. Refused: anything not a string; anything not starting with exactly
 * one `/` (`https://…`, `//host`, `/\host`, `evil.com`); any backslash (browsers
 * read `\` as `/` in a URL); any control character (the URL parser strips tab,
 * CR and LF, so `/\t/host` becomes `//host`); and anything that still resolves
 * off-origin or to a `//` path once parsed (`/.//host`).
 */
export function safeReturnPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (raw[0] !== "/" || raw[1] === "/") return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN || url.pathname.startsWith("//")) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `/login`, carrying `requested` as `?next=` when it is a safe path worth returning to. */
export function loginPathWithReturn(requested: unknown, loginPath = "/login"): string {
  const next = safeReturnPath(requested);
  return next && next !== "/" ? `${loginPath}?next=${encodeURIComponent(next)}` : loginPath;
}

/** What a proxy puts under `REQUEST_PATH_HEADER`: the path and query, minus
 *  Next's `_rsc` cache-buster, which is not part of where the person was. */
export function requestPathOf(url: URL): string {
  const search = new URLSearchParams(url.search);
  search.delete("_rsc");
  const query = search.toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

/** The return cookie rides the same `lax`, httpOnly, ten-minute budget as the
 *  state cookie beside it: admin's return is a cross-site top-level GET. */
export function returnCookieOptions(secure: boolean) {
  return oauthCookieOptions(secure);
}

export function clearedReturnCookieOptions(secure: boolean) {
  return { ...oauthCookieOptions(secure), maxAge: 0 };
}
